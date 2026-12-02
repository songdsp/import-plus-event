/* -------------------------------------------------------------------------
   Import Audio and Create Events
   -------------------------------------------------------------------------
   Menu:  Scripts > Event Creation > Import Audio and Create Events...

   1. Pick a source folder (optionally recursive) in the import dialog.
   2. Each audio file name is validated against the naming rule
        Category_Sub_..._Name   (each segment PascalCase, 2..8 segments)
      e.g. Monster_Dragon_SkillA_Cast.wav -> event:/Monster/Dragon/SkillA/Cast
   3. Invalid / conflicting / already-existing files are NOT imported.
      Valid files are imported, then the folder hierarchy and the event are
      created, with the audio placed on the event timeline.
   4. A summary window shows the report; "Save Log" writes it to a file.

   Spec: docs/build-spec-event-creation.md
   ------------------------------------------------------------------------- */

var global = this;

(function () {

    if (!(studio.version.productVersion == 2 && studio.version.majorVersion >= 2)) {
        console.warn("ImportAndCreateEvents: requires FMOD Studio 2.02 or later, not loaded.");
        return;
    }

    // ---------------------------------------------------------------------
    // Configuration
    // ---------------------------------------------------------------------
    var CONFIG = {
        segmentPattern:    /^[A-Z][A-Za-z0-9]*$/,
        minSegments:       2,
        maxSegments:       8,
        audioExtensions:   ["wav", "mp3", "ogg", "aif", "aiff", "flac"],
        recursiveDefault:  true,
        withSpatializer:   false,
        spatializerByRoot: { /* "Monster": true */ },
        fallbackLength:    1.0,                     // seconds, if the asset reports no length
        logFilePrefix:     "ImportAndCreateEvents_",
        bankPath:          null,                    // e.g. "bank:/SFX" to assign created events
    };

    var STATUS = {
        IMPORT:   "IMPORT",
        CREATED:  "CREATED",
        SKIPPED:  "SKIPPED",
        INVALID:  "INVALID",
        CONFLICT: "CONFLICT",
        ERROR:    "ERROR",
    };

    // Remembered within the session.
    var session = { lastSource: "", lastLogDir: "" };

    // ---------------------------------------------------------------------
    // Small helpers
    // ---------------------------------------------------------------------
    function normalizePath(p) {
        return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
    }

    function dirOf(p) {
        var i = p.lastIndexOf("/");
        return i >= 0 ? p.substr(0, i) : "";
    }

    function fileNameOf(p) {
        var i = p.lastIndexOf("/");
        return i >= 0 ? p.substr(i + 1) : p;
    }

    function extOf(name) {
        var i = name.lastIndexOf(".");
        return i > 0 ? name.substr(i + 1).toLowerCase() : "";
    }

    function projectRoot() {
        return dirOf(normalizePath(studio.project.filePath));
    }

    function pad2(n) { return (n < 10 ? "0" : "") + n; }

    // FMOD 2.03's JS engine returns Date.now() relative to the Windows FILETIME
    // epoch (1601) instead of 1970, i.e. 369 years in the future, and reports
    // the time zone as UTC. Correct the epoch and format explicitly as UTC.
    var FILETIME_EPOCH_OFFSET_MS = 11644473600000;
    function now() {
        var t = Date.now();
        if (new Date(t).getUTCFullYear() > 2200) t -= FILETIME_EPOCH_OFFSET_MS;
        return new Date(t);
    }

    function timestamp(d, compact) {
        var date = d.getUTCFullYear() + (compact ? "" : "-") + pad2(d.getUTCMonth() + 1) + (compact ? "" : "-") + pad2(d.getUTCDate());
        var time = pad2(d.getUTCHours()) + (compact ? "" : ":") + pad2(d.getUTCMinutes()) + (compact ? "" : ":") + pad2(d.getUTCSeconds());
        return compact ? date + "-" + time + "Z" : date + " " + time + " UTC";
    }

    function padRight(s, n) {
        s = String(s);
        while (s.length < n) s += " ";
        return s;
    }

    function escapeHtml(s) {
        return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function compareStr(a, b) { return a < b ? -1 : (a > b ? 1 : 0); }

    function ruleText() {
        return "segments " + CONFIG.minSegments + ".." + CONFIG.maxSegments + ", " + String(CONFIG.segmentPattern);
    }

    // ---------------------------------------------------------------------
    // Scan (file system; works in menu/script context only, not over TCP)
    // ---------------------------------------------------------------------
    function scanSource(dir, recursive) {
        var F = studio.system.readDirFilters;
        var files = [], ignored = [];
        var root = normalizePath(dir);

        function walk(abs, rel, depth) {
            var names = studio.system.readDir(abs, F.Files | F.NoDotAndDotDot) || [];
            names.forEach(function (n) {
                var r = rel ? rel + "/" + n : n;
                if (CONFIG.audioExtensions.indexOf(extOf(n)) >= 0) {
                    files.push({ absPath: abs + "/" + n, relPath: r, depth: depth });
                } else {
                    ignored.push({ relPath: r });
                }
            });
            if (recursive) {
                var dirs = studio.system.readDir(abs, F.Dirs | F.NoDotAndDotDot) || [];
                dirs.forEach(function (d) {
                    walk(abs + "/" + d, rel ? rel + "/" + d : d, depth + 1);
                });
            }
        }

        walk(root, "", 0);
        return { files: files, ignored: ignored };
    }

    // ---------------------------------------------------------------------
    // Naming rule
    // ---------------------------------------------------------------------
    function parseName(fileName) {
        var dot = fileName.lastIndexOf(".");
        var base = dot > 0 ? fileName.substr(0, dot) : fileName;
        var segs = base.split("_");

        if (segs.length < CONFIG.minSegments || segs.length > CONFIG.maxSegments) {
            return { ok: false, reason: "need " + CONFIG.minSegments + ".." + CONFIG.maxSegments + " segments, got " + segs.length };
        }
        for (var i = 0; i < segs.length; i++) {
            if (segs[i] === "") return { ok: false, reason: "empty segment" };
            if (!CONFIG.segmentPattern.test(segs[i])) return { ok: false, reason: "invalid segment \"" + segs[i] + "\"" };
        }
        return {
            ok: true,
            segments: segs,
            folders: segs.slice(0, segs.length - 1),
            eventName: segs[segs.length - 1],
            eventPath: "event:/" + segs.join("/"),
        };
    }

    // ---------------------------------------------------------------------
    // Project queries (read only)
    // ---------------------------------------------------------------------
    function childItems(folder) {
        return (folder && folder.items) ? folder.items : [];
    }

    // Walk the existing event-folder tree along `segments` and report the
    // first problem: a segment occupied by a non-folder, or a case mismatch.
    function checkAgainstProject(item) {
        var parent = studio.project.workspace.masterEventFolder;
        var segs = item.segments;

        for (var i = 0; i < segs.length; i++) {
            var name = segs[i];
            var isLast = (i === segs.length - 1);
            var exact = null, ci = null;
            childItems(parent).forEach(function (kid) {
                if (kid.name === name) exact = kid;
                else if (String(kid.name).toLowerCase() === name.toLowerCase()) ci = kid;
            });

            if (exact) {
                if (isLast) return null;    // exact target exists: handled by the SKIPPED / occupied-by-folder check
                if (exact.isOfExactType("EventFolder")) { parent = exact; continue; }
                return "path segment \"" + name + "\" is an existing " + (exact.isOfExactType("Event") ? "event" : exact.entity);
            }
            if (ci) return "case mismatch with existing \"" + ci.name + "\"";
            return null;                     // everything below this point will be created
        }
        return null;
    }

    // Only a root-level asset collides with a new import (imports always land
    // in the assets root). Windows file names are case-insensitive.
    function findRootAsset(fileName) {
        var maf = studio.project.workspace.masterAssetFolder;
        var a = maf.getAsset(fileName);
        if (a && a.isOfType("AudioFile")) return a;
        var lower = fileName.toLowerCase();
        var all = studio.project.model.AudioFile.findInstances();
        for (var i = 0; i < all.length; i++) {
            var p = all[i].getAssetPath();
            if (p.indexOf("/") < 0 && p.toLowerCase() === lower) return all[i];
        }
        return null;
    }

    // ---------------------------------------------------------------------
    // Plan (no project modification)
    // ---------------------------------------------------------------------
    function planBatch(files, ignored) {
        var items = (files || []).map(function (f) {
            var absPath = normalizePath(f.absPath);
            return {
                absPath: absPath,
                relPath: f.relPath || fileNameOf(absPath),
                depth: f.depth || 0,
                fileName: fileNameOf(absPath),
                status: null,
                reason: "",
            };
        });

        function pending() { return items.filter(function (it) { return it.status === null; }); }
        function mark(it, status, reason) { it.status = status; it.reason = reason || ""; }

        // 1. naming rule
        items.forEach(function (it) {
            var r = parseName(it.fileName);
            if (!r.ok) { mark(it, STATUS.INVALID, r.reason); return; }
            it.segments = r.segments;
            it.folders = r.folders;
            it.eventName = r.eventName;
            it.eventPath = r.eventPath;
        });

        // 2. duplicates within the batch (same target event path)
        var byPath = {};
        pending().forEach(function (it) { (byPath[it.eventPath] = byPath[it.eventPath] || []).push(it); });
        Object.keys(byPath).forEach(function (k) {
            var group = byPath[k];
            if (group.length < 2) return;
            group.sort(function (a, b) { return (a.depth - b.depth) || compareStr(a.relPath, b.relPath); });
            for (var i = 1; i < group.length; i++) {
                mark(group[i], STATUS.CONFLICT, "duplicate target, winner: " + group[0].relPath);
            }
        });

        // 3. target already exists in the project
        pending().forEach(function (it) {
            var existing = studio.project.lookup(it.eventPath);
            if (!existing) return;
            if (existing.isOfExactType("Event")) mark(it, STATUS.SKIPPED, "event already exists");
            else mark(it, STATUS.CONFLICT, "target path is occupied by an existing " + (existing.isOfType("Folder") ? "folder" : existing.entity));
        });

        // 4a. path segments vs. existing project tree (non-folder / case mismatch)
        pending().forEach(function (it) {
            var problem = checkAgainstProject(it);
            if (problem) mark(it, STATUS.CONFLICT, problem);
        });

        // 4b. case collisions within the batch
        var casings = {};   // lower-case node path -> { casing: count }
        pending().forEach(function (it) {
            for (var k = 1; k <= it.segments.length; k++) {
                var node = it.segments.slice(0, k).join("/");
                var key = node.toLowerCase();
                casings[key] = casings[key] || {};
                casings[key][node] = (casings[key][node] || 0) + 1;
            }
        });
        var winners = {};
        Object.keys(casings).forEach(function (key) {
            var variants = Object.keys(casings[key]);
            if (variants.length < 2) return;
            variants.sort(function (a, b) { return (casings[key][b] - casings[key][a]) || compareStr(a, b); });
            winners[key] = variants[0];
        });
        pending().forEach(function (it) {
            for (var k = 1; k <= it.segments.length; k++) {
                var node = it.segments.slice(0, k).join("/");
                var w = winners[node.toLowerCase()];
                if (w && w !== node) {
                    var mine = it.segments[k - 1];
                    var theirs = w.split("/")[k - 1];
                    mark(it, STATUS.CONFLICT, "case mismatch: \"" + mine + "\" vs \"" + theirs + "\" in this batch");
                    return;
                }
            }
        });

        // 5. event vs. folder within the batch (event wins)
        var batchEvents = {};
        pending().forEach(function (it) { batchEvents[it.eventPath] = it; });
        pending().forEach(function (it) {
            for (var k = 1; k < it.segments.length; k++) {
                var prefix = "event:/" + it.segments.slice(0, k).join("/");
                if (batchEvents[prefix]) {
                    mark(it, STATUS.CONFLICT, "path segment \"" + it.segments[k - 1] + "\" is an event in this batch (" + batchEvents[prefix].relPath + ")");
                    return;
                }
            }
        });

        // 6. whatever is left gets imported
        pending().forEach(function (it) {
            mark(it, STATUS.IMPORT, "");
            it.reuseAsset = findRootAsset(it.fileName);
        });

        items.sort(function (a, b) { return compareStr(a.relPath, b.relPath); });
        return { items: items, ignored: ignored || [] };
    }

    function countBy(items, status) {
        return items.filter(function (it) { return it.status === status; }).length;
    }

    // ---------------------------------------------------------------------
    // Execute
    // ---------------------------------------------------------------------
    function ensureFolderPath(names) {
        var parent = studio.project.workspace.masterEventFolder;
        for (var i = 0; i < names.length; i++) {
            var name = names[i];
            var found = null;
            childItems(parent).forEach(function (kid) { if (kid.name === name) found = kid; });
            if (found) {
                if (!found.isOfExactType("EventFolder")) throw new Error("path segment \"" + name + "\" is not a folder");
                parent = found;
                continue;
            }
            var f = studio.project.create("EventFolder");
            f.name = name;
            f.folder = parent;
            parent = f;
        }
        return parent;
    }

    function wantsSpatializer(item) {
        var root = item.segments[0];
        if (CONFIG.spatializerByRoot.hasOwnProperty(root)) return !!CONFIG.spatializerByRoot[root];
        return CONFIG.withSpatializer;
    }

    function safeDelete(obj) {
        try { if (obj && obj.isValid) studio.project.deleteObject(obj); } catch (e) { /* ignore */ }
    }

    function executePlan(plan) {
        var bank = CONFIG.bankPath ? studio.project.lookup(CONFIG.bankPath) : null;

        plan.items.filter(function (it) { return it.status === STATUS.IMPORT; })
            .sort(function (a, b) { return compareStr(a.eventPath, b.eventPath); })
            .forEach(function (it) {
                var asset = it.reuseAsset, imported = false, ev = null;
                try {
                    if (!asset) {
                        asset = studio.project.importAudioFile(it.absPath);
                        imported = !!asset;
                    }
                    if (!asset) { it.status = STATUS.ERROR; it.reason = "import failed"; return; }

                    var folder = ensureFolderPath(it.folders);
                    ev = studio.project.workspace.addEvent(it.eventName, wantsSpatializer(it));
                    ev.folder = folder;

                    var track = ev.addGroupTrack(it.eventName);
                    var len = asset.length > 0 ? asset.length : CONFIG.fallbackLength;
                    var snd = track.addSound(ev.timeline, "SingleSound", 0, len);
                    snd.audioFile = asset;

                    if (bank) ev.relationships.banks.add(bank);

                    var path = ev.getPath();
                    if (!ev.isValid || !snd.isValid || path !== it.eventPath) {
                        throw new Error("created event is invalid" + (path !== it.eventPath ? " (got " + path + ")" : ""));
                    }
                    it.status = STATUS.CREATED;
                    it.reason = it.reuseAsset ? "reused existing asset" : "";
                } catch (e) {
                    safeDelete(ev);
                    if (imported) safeDelete(asset);   // also removes the copied file from the assets folder
                    it.status = STATUS.ERROR;
                    it.reason = String(e && e.message ? e.message : e);
                }
            });
        return plan;
    }

    // ---------------------------------------------------------------------
    // Report
    // ---------------------------------------------------------------------
    function summaryLine(plan) {
        var it = plan.items;
        return "created " + countBy(it, STATUS.CREATED) +
            " · skipped " + countBy(it, STATUS.SKIPPED) +
            " · invalid " + countBy(it, STATUS.INVALID) +
            " · conflict " + countBy(it, STATUS.CONFLICT) +
            " · error " + countBy(it, STATUS.ERROR) +
            " · ignored " + plan.ignored.length;
    }

    function formatReport(plan, meta) {
        meta = meta || {};
        var W = 44;
        var lines = [];
        lines.push("FMOD Import & Create Events — " + timestamp(meta.date || now(), false));
        lines.push("Project : " + normalizePath(studio.project.filePath));
        lines.push("Source  : " + (meta.source || "(file list)") + (meta.recursive === undefined ? "" : "   (recursive: " + (meta.recursive ? "yes" : "no") + ")"));
        lines.push("Rule    : " + ruleText());
        lines.push("Result  : " + summaryLine(plan));

        function section(title, status, fmt) {
            var list = plan.items.filter(function (it) { return it.status === status; });
            lines.push("");
            lines.push("== " + title + " (" + list.length + ") ==");
            list.forEach(function (it) { lines.push(fmt(it)); });
        }

        section("CREATED", STATUS.CREATED, function (it) {
            return padRight(it.eventPath, W) + " <- " + it.relPath + (it.reason ? "   [" + it.reason + "]" : "");
        });
        section("SKIPPED — event already exists, not imported", STATUS.SKIPPED, function (it) {
            return padRight(it.relPath, W) + " " + it.eventPath;
        });
        section("INVALID NAME — not imported", STATUS.INVALID, function (it) {
            return padRight(it.relPath, W) + " " + it.reason;
        });
        section("CONFLICT — not imported", STATUS.CONFLICT, function (it) {
            return padRight(it.relPath, W) + " " + it.reason;
        });
        section("ERROR", STATUS.ERROR, function (it) {
            return padRight(it.relPath, W) + " " + it.reason;
        });
        section("NOT EXECUTED", STATUS.IMPORT, function (it) {
            return padRight(it.relPath, W) + " " + it.eventPath;
        });
        // drop the NOT EXECUTED header when empty (only appears for dry runs)
        if (lines[lines.length - 1] === "== NOT EXECUTED (0) ==") { lines.pop(); lines.pop(); }

        lines.push("");
        lines.push("== IGNORED — not audio (" + plan.ignored.length + ") ==");
        plan.ignored.forEach(function (f) { lines.push(f.relPath); });

        return lines.join("\n") + "\n";
    }

    // ---------------------------------------------------------------------
    // Log saving
    // ---------------------------------------------------------------------
    function saveLog(path, text) {
        path = normalizePath(String(path || "").trim());
        if (!path) return { ok: false, message: "Please choose a log file path." };
        if (!/\.(log|txt)$/i.test(path)) path += ".log";

        var f = studio.system.getFile(path);
        if (!f) return { ok: false, message: "File access is not available in this context." };
        if (!f.open(studio.system.openMode.WriteOnly)) {
            return { ok: false, message: "Cannot write " + path + " (does the folder exist?)" };
        }
        var written = f.writeText(text);
        f.close();
        if (written < 0) return { ok: false, message: "Failed to write " + path };
        session.lastLogDir = dirOf(path);
        return { ok: true, path: path };
    }

    function defaultLogPath(date) {
        var dir = session.lastLogDir || projectRoot();
        return dir + "/" + CONFIG.logFilePrefix + timestamp(date, true) + ".log";
    }

    // ---------------------------------------------------------------------
    // UI: import dialog
    // ---------------------------------------------------------------------
    var COLORS = {};
    COLORS[STATUS.IMPORT] = "YellowGreen";
    COLORS[STATUS.SKIPPED] = "Gray";
    COLORS[STATUS.INVALID] = "#E05A5A";
    COLORS[STATUS.CONFLICT] = "Orange";

    function previewHtml(plan) {
        var order = [STATUS.IMPORT, STATUS.SKIPPED, STATUS.INVALID, STATUS.CONFLICT];
        var html = "";
        order.forEach(function (st) {
            plan.items.filter(function (it) { return it.status === st; }).forEach(function (it) {
                var detail = st === STATUS.IMPORT
                    ? "→ " + it.eventPath + (it.reuseAsset ? " (reuse existing asset)" : "")
                    : (st === STATUS.SKIPPED ? it.eventPath + " already exists" : it.reason);
                html += '<font color="' + COLORS[st] + '">' + padRight(st, 9).replace(/ /g, "&nbsp;") + "</font>" +
                    escapeHtml(it.relPath) + '&nbsp;&nbsp;<font color="Gray">' + escapeHtml(detail) + "</font><br/>";
            });
        });
        if (plan.ignored.length) {
            html += '<font color="Gray">IGNORED&nbsp;&nbsp;' + plan.ignored.length + " non-audio file(s)</font><br/>";
        }
        return '<span style="font-family:monospace">' + (html || '<font color="Gray">No audio files found.</font>') + "</span>";
    }

    function showImportDialog() {
        var state = { plan: null, scan: null, source: "", recursive: CONFIG.recursiveDefault, go: false };

        function refresh(widget) {
            var source = normalizePath(widget.findWidget("m_source").text().trim());
            var recursive = widget.findWidget("m_recursive").isChecked();
            var preview = widget.findWidget("m_preview");
            var counts = widget.findWidget("m_counts");
            var goButton = widget.findWidget("m_go");

            state.plan = null;
            goButton.setEnabled(false);

            if (!source) {
                preview.setHtml('<font color="Gray">Choose a source folder.</font>');
                counts.setText("");
                return;
            }
            try {
                var dirCheck = studio.system.getFile(source);
                if (dirCheck && !dirCheck.exists()) throw new Error("Folder does not exist: " + source);
                state.scan = scanSource(source, recursive);
                state.plan = planBatch(state.scan.files, state.scan.ignored);
            } catch (e) {
                preview.setHtml('<font color="#E05A5A">' + escapeHtml(e && e.message ? e.message : e) + "</font>");
                counts.setText("");
                return;
            }
            state.source = source;
            state.recursive = recursive;
            session.lastSource = source;

            var items = state.plan.items;
            var n = countBy(items, STATUS.IMPORT);
            preview.setHtml(previewHtml(state.plan));
            counts.setText(n + " to import · " + countBy(items, STATUS.SKIPPED) + " skip · " +
                countBy(items, STATUS.INVALID) + " invalid · " + countBy(items, STATUS.CONFLICT) + " conflict · " +
                state.plan.ignored.length + " ignored");
            goButton.setEnabled(n > 0);
        }

        studio.ui.showModalDialog({
            windowTitle: "Import Audio and Create Events",
            windowWidth: 760,
            windowHeight: 560,
            widgetType: studio.ui.widgetType.Layout,
            layout: studio.ui.layoutType.VBoxLayout,
            items: [
                { widgetType: studio.ui.widgetType.Label, text: "Source folder" },
                {
                    widgetType: studio.ui.widgetType.PathLineEdit,
                    widgetId: "m_source",
                    pathType: studio.ui.pathType.Directory,
                    caption: "Select source folder",
                    text: session.lastSource,
                    onEditingFinished: function () { refresh(this); },
                },
                {
                    widgetType: studio.ui.widgetType.CheckBox,
                    widgetId: "m_recursive",
                    text: "Include subfolders",
                    isChecked: CONFIG.recursiveDefault,
                    onToggled: function () { refresh(this); },
                },
                {
                    widgetType: studio.ui.widgetType.Label,
                    wordWrap: true,
                    text: "Naming rule: Category_Sub_..._Name, " + CONFIG.minSegments + "-" + CONFIG.maxSegments +
                        " segments, each starting with an upper-case letter (A-Z, a-z, 0-9 only). " +
                        "Example: Monster_Dragon_SkillA_Cast.wav → event:/Monster/Dragon/SkillA/Cast",
                },
                {
                    widgetType: studio.ui.widgetType.TextEdit,
                    widgetId: "m_preview",
                    isReadOnly: true,
                    html: '<font color="Gray">Choose a source folder, then press Refresh if the preview does not update.</font>',
                    stretchFactor: 1,
                },
                { widgetType: studio.ui.widgetType.Label, widgetId: "m_counts", text: "" },
                {
                    widgetType: studio.ui.widgetType.Layout,
                    layout: studio.ui.layoutType.HBoxLayout,
                    contentsMargins: { left: 0, top: 8, right: 0, bottom: 0 },
                    items: [
                        { widgetType: studio.ui.widgetType.PushButton, text: "Refresh", onClicked: function () { refresh(this); } },
                        { widgetType: studio.ui.widgetType.Spacer, sizePolicy: { horizontalPolicy: studio.ui.sizePolicy.MinimumExpanding } },
                        { widgetType: studio.ui.widgetType.PushButton, text: "Cancel", onClicked: function () { this.closeDialog(); } },
                        {
                            widgetType: studio.ui.widgetType.PushButton,
                            widgetId: "m_go",
                            text: "Import && Create",
                            isEnabled: false,
                            onClicked: function () {
                                refresh(this);   // re-plan right before executing
                                if (state.plan && countBy(state.plan.items, STATUS.IMPORT) > 0) {
                                    state.go = true;
                                    this.closeDialog();
                                }
                            },
                        },
                    ],
                },
            ],
        });

        if (!state.go) return;

        var date = now();
        executePlan(state.plan);
        var report = formatReport(state.plan, { date: date, source: state.source, recursive: state.recursive });
        console.log(report);
        showSummaryDialog(state.plan, report, date);
    }

    // ---------------------------------------------------------------------
    // UI: summary dialog
    // ---------------------------------------------------------------------
    function showSummaryDialog(plan, report, date) {
        studio.ui.showModalDialog({
            windowTitle: "Import & Create Events — Done",
            windowWidth: 820,
            windowHeight: 600,
            widgetType: studio.ui.widgetType.Layout,
            layout: studio.ui.layoutType.VBoxLayout,
            items: [
                { widgetType: studio.ui.widgetType.Label, text: summaryLine(plan) },
                {
                    widgetType: studio.ui.widgetType.TextEdit,
                    widgetId: "m_report",
                    isReadOnly: true,
                    html: '<pre style="font-family:monospace">' + escapeHtml(report) + "</pre>",
                    stretchFactor: 1,
                },
                {
                    widgetType: studio.ui.widgetType.Layout,
                    layout: studio.ui.layoutType.HBoxLayout,
                    contentsMargins: { left: 0, top: 0, right: 0, bottom: 0 },
                    items: [
                        { widgetType: studio.ui.widgetType.Label, text: "Log file" },
                        {
                            widgetType: studio.ui.widgetType.PathLineEdit,
                            widgetId: "m_logPath",
                            pathType: studio.ui.pathType.SaveFile,
                            caption: "Save log as",
                            text: defaultLogPath(date),
                            stretchFactor: 1,
                        },
                    ],
                },
                {
                    widgetType: studio.ui.widgetType.Layout,
                    layout: studio.ui.layoutType.HBoxLayout,
                    contentsMargins: { left: 0, top: 8, right: 0, bottom: 0 },
                    items: [
                        { widgetType: studio.ui.widgetType.Label, widgetId: "m_status", text: "Log not saved.", wordWrap: true, stretchFactor: 1 },
                        {
                            widgetType: studio.ui.widgetType.PushButton,
                            text: "Save Log",
                            onClicked: function () {
                                var status = this.findWidget("m_status");
                                var r = saveLog(this.findWidget("m_logPath").text(), report);
                                if (r.ok) {
                                    status.setText('<font color="YellowGreen">Saved: ' + escapeHtml(r.path) + "</font>");
                                    console.log("ImportAndCreateEvents: log saved to " + r.path);
                                } else {
                                    status.setText('<font color="#E05A5A">' + escapeHtml(r.message) + "</font>");
                                }
                            },
                        },
                        { widgetType: studio.ui.widgetType.PushButton, text: "Close", onClicked: function () { this.closeDialog(); } },
                    ],
                },
            ],
        });
    }

    // ---------------------------------------------------------------------
    // Menu + global API (the global object is used for TCP-based tests)
    // ---------------------------------------------------------------------
    studio.menu.addMenuItem({
        name: "Event Creation\\Import Audio and Create Events...",
        execute: showImportDialog,
    });

    global.ImportAndCreateEvents = {
        CONFIG: CONFIG,
        parseName: parseName,
        planBatch: planBatch,
        executePlan: executePlan,
        formatReport: formatReport,
        saveLog: saveLog,
        // files: [{ absPath, relPath, depth }]; opts: { dryRun, source, recursive }
        runWithFiles: function (files, opts) {
            opts = opts || {};
            var plan = planBatch(files, opts.ignored || []);
            if (!opts.dryRun) executePlan(plan);
            return formatReport(plan, { source: opts.source, recursive: opts.recursive });
        },
    };

})();

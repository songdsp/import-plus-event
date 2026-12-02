# Import Audio and Create Events

FMOD Studio 脚本。它根据音频文件名导入音频，并根据名字自动创建带文件夹层级的 Event：

导入+创建事件后会生成报告，统计结果以及不符合命名规范的资产，结果可保存为日志。

## 要求

**FMOD Studio 2.02及以上**

---

## 1. 安装

### 项目级安装：

克隆到本地：

```powershell
git clone https://github.com/songdsp/import-plus-event.git
cd import-plus-event/
```

把下面的 `..\example-project\` 替换为你自己项目的根目录：

```powershell
   Copy-Item -Path ".\Scripts" -Destination "..\example-project" -Recurse -Force
```

### 全局安装：

把`C:\path\to\FMOD Studio`换成你的FMOD Studio安装目录：

```powershell
Copy-Item -Path ".\Scripts" -Destination "C:\path\to\FMOD Studio" -Recurse -Force
```

### 确认：

打开项目。如果项目本来就开着，菜单 `Scripts > Reload`。

出现 `Scripts > Event Creation > Import Audio and Create Events...`，安装成功。

若失败：按 `Ctrl+0` 打开 Console查看报错。

---

## 2. 运行

1. 打开菜单 `Scripts > Event Creation > Import Audio and Create Events...`。

2. 选择音频。下面两种方式可以单独用，也可以一起用：

   - **Add Files...**（仅 Windows）：会弹出系统文件选择框，按住 `Ctrl` 或 `Shift` 可以多选。要选不同文件夹里的文件，就多点几次，重复的文件会自动去掉。点 **Clear** 清空已添加的文件。
   - **Source folder**（可选）：点 **Browse** 选一个文件夹，或者粘贴路径后按回车。文件夹里的所有音频都会加入。勾选 **Include subfolders** 时，子文件夹也会扫描。

3. 在预览区查看每个文件的判定结果：

   | 标记           | 含义                             | 是否导入 |
   | -------------- | -------------------------------- | -------- |
   | IMPORT（绿）   | 合法，将导入并创建 Event         | 是       |
   | SKIP（灰）     | 同路径的 Event 已存在            | 否       |
   | INVALID（红）  | 命名不合法，附原因               | 否       |
   | CONFLICT（橙） | 与项目或同批其他文件冲突，附原因 | 否       |

   如果预览没有刷新，点 **Refresh**。

4. 点 **Import & Create**。没有可导入的文件时，这个按钮不可点。

5. 完成后会弹出**总结窗口**，显示完整清单，同一份清单也会输出到 Console。

   - **Save Log**：保存清单。默认保存到 `<项目根目录>/ImportAndCreateEvents_YYYYMMDD-HHMMSSZ.log`；也可以先点 Browse 选别的位置再保存。
   - **Close**：关闭窗口，不保存 log。

创建出的 Event 包含一条与 Event 同名的音轨，音轨上放一个 Single Instrument，从 0 秒开始，长度等于音频时长。

---

## 3. 设计思路&关键取舍

### 3.1 先规划，后执行

整个流程分成两个阶段：

- **规划（`planBatch`）**：只读取项目，不做任何修改，给每个文件定一个状态。这一步的结果直接放到窗口里预览，这样就不用等执行完才发现有些文件名字不合法。
- **执行（`executePlan`）**：只处理状态为 IMPORT 的文件。依次导入音频、创建文件夹和 Event、放入 Instrument，最后检查 Event 是否有效、路径是否正确。

### 3.2 规划规则避免冲突（按顺序判定）

- **命名校验**：按 R1 到 R3 检查，不通过的判为 INVALID。

- **同批重复**：多个文件指向同一个 Event 时，层级浅的优先，层级相同时按路径字母序，其余判为 CONFLICT。这一步必须在导入前做，因为 FMOD 会把同名文件合并成同一个资产，后导入的会覆盖先导入的。

- **已存在**：`studio.project.lookup(eventPath)` 能找到 Event 的判为 SKIP。这是重复运行不产生重复的主要保证。

- **大小写冲突**：`lookup` 区分大小写，如果不处理，会建出 `Ui` 和 `UI` 两个并列文件夹。脚本会逐级比较名字：项目里已有的写法优先；项目里都没有时，文件多的写法优先。

- **Event 与文件夹互相占位**：路径中的某一段已经是 Event，或者目标路径已经是一个文件夹，判为 CONFLICT。同一批里两者都有时，Event 优先。

- **资产复用**：Event 不存在、但 Assets 中已有同名资产时（例如回退之后再运行），直接复用这个资产，不会重新导入出一份重复文件。

### 3.3 界面

- **多选文件**：FMOD 脚本 UI 自带的文件选择控件 `PathLineEdit` 只能选一整个文件夹。为了更方便导入想要的文件，脚本改为调用 `studio.system.start` 运行 PowerShell，打开 Windows 自带的 `OpenFileDialog`（开启 `Multiselect`，并挂在置顶窗体上，确保显示在 FMOD 前面）。路径里的非 ASCII 字符会转义成 `\uXXXX` 再传回脚本，避免中文路径乱码。但缺点是MacOS没法用文件多选。
- **Log 可选保存**：脚本没法用代码直接弹出文件选择器，所以总结窗口用 SaveFile 类型的 `PathLineEdit` 加上 Save Log 按钮实现：不点 Save Log 就不写文件；保存失败时显示红色错误，可以修改路径后重试，关键就是写文件的路径要保证一定有效。

**3.4 进一步规定行为**

题目没有明确说命名和事件创建规则是什么，我默认的规则是：

| 要求                                                         | 不合法示例                                                   |
| ------------------------------------------------------------ | ------------------------------------------------------------ |
| 2 到 8 段                                                    | `Explosion.wav`（只有 1 段）                                 |
| 不允许空段                                                   | `Monster__Cast.wav`、`Monster_Cast_.wav`                     |
| 每段以大写字母开头，只包含字母和数字（`/^[A-Z][A-Za-z0-9]*$/`） | `monster_dragon_bite.wav`、`Monster_Dra-gon_Bite.wav`、`Monster_Dragon Fly.wav`、`Player_Footstep_Grass_02.wav` |

考虑到实际项目中有不同命名规则，因此脚本预留了规则配置：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `segmentPattern` | `/^[A-Z][A-Za-z0-9]*$/` | 每一段的命名规则 |
| `minSegments` / `maxSegments` | `2` / `8` | 段数范围 |
| `audioExtensions` | `wav mp3 ogg aif aiff flac` | 会被扫描的扩展名 |
| `recursiveDefault` | `true` | "Include subfolders"的默认值 |
| `withSpatializer` | `false` | 创建 Event 时是否添加 Spatializer |
| `spatializerByRoot` | `{}` | 按第一段单独设置，例如 `{ "Monster": true }` |
| `fallbackLength` | `1.0` | 读不到音频长度时，Instrument 的长度（秒） |
| `logFilePrefix` | `ImportAndCreateEvents_` | 默认 log 文件名的前缀 |
| `bankPath` | `null` | 例如 `"bank:/SFX"`，新建的 Event 会分配到这个 Bank |

可以按照想要的命名风格和事件规格修改配置。

---

## 4. 可行性验证

测试环境为 FMOD Studio 2.03.14，在开启 script server（TCP 3663）的情况下，用Claude写以下脚本：

| 工具                                                      | 用途                                                         |
| --------------------------------------------------------- | ------------------------------------------------------------ |
| `tools/fmod_eval.py <file.js>`                            | 把 JS 发送到 FMOD（TCP 3663）执行，并打印返回值              |
| `tools/run_import_test.py [--dry] [--no-recursive] [dir]` | 用 Python 扫描源目录，调用脚本的核心逻辑并打印清单。`--dry` 只预览，不导入 |
| `tools/hot_reload.py`                                     | 不重启 FMOD 就能重新加载核心逻辑，供 TCP 测试使用。菜单仍使用旧版本，要更新菜单需执行 `Scripts > Reload` |

然后自动调用并核对结果。测试源我列举了 `test-audio/` 中的 22 个 wav 文件，其中 8 个合法、11 个不合法、3 个冲突。测试项目和结果：

### 4.1 API 可行性

| # | 项目 | 结论 |
|---|---|---|
| T1 | 创建文件夹 → Event → 音轨 → Single Instrument → 绑定音频 | ✅ 整条链路可用 |
| T2 | 读取音频长度（`AudioFile.length`） | ✅ 单位为秒 |
| T3 | 导入外部文件（`importAudioFile`） | ✅ 文件被复制到 Assets 根目录。同名文件再次导入会返回同一个资产，所以需要在导入前去重 |
| T4 | 导入 Assets 内已有的文件 | ✅ 只登记，不复制 |
| T6 | 在菜单环境中扫描文件夹、写入文件（`readDir`、`getFile`） | ✅ 可用，写中文不乱码 |
| T7 | 写入不存在的目录 | ❌ 会失败，脚本会显示错误 |
| T8 | `lookup` 是否区分大小写 | 区分，所以脚本自己做了大小写冲突检查 |
| T10 | 删除资产 | 磁盘上的文件也会一起删除 |
| T13 | 用代码打开文件选择器 | ❌ 做不到，只能用控件自带的 Browse 按钮 |

### 4.2 功能测试

| 用例 | 结果 |
|---|---|
| 第一次运行（包含子文件夹） | ✅ 创建 8 · 不合规 11 · 冲突 3，与预期逐个文件一致。共 11 个文件夹，`assets/` 中正好 8 个文件 |
| 第二次运行（幂等） | ✅ 创建 0 · 跳过 8，Event、文件夹、资产数量都不变 |
| 资产在、Event 不在 | ✅ 8 个全部复用已有资产，没有新增文件 |
| 不勾选子文件夹 | ✅ `Dup/` 中的文件不会被扫描，冲突从 3 个变为 2 个 |
| 源文件夹中有 `readme.txt` | ✅ 计为"忽略 1" |
| 生成的 Event 结构 | ✅ 每个 Event 都有效，有 1 条同名音轨和 1 个 Single Instrument，长度等于音频时长 |

---

## 5. 已知局限

- **撤销操作导致崩溃**：测试中，"导入 + 创建"之后通过脚本执行撤销，FMOD 直接崩溃，未保存的 Event 全部丢失。再加上导入无法撤销，因为导入会立即写入 `Assets/` 和项目元数据，Undo 和 Revert 都删不掉。要删除只能在 Assets 浏览器里手动删，删除时磁盘上的文件也会一起删掉。因此综合考虑，撤销这个功能决定暂时不做。
- **多选文件只支持 Windows**：在 Mac 上 Add Files... 按钮不可用，只能选文件夹。选择框打开期间 FMOD 会卡住，选完就恢复。如果要实现音频文件直接选择，系统中需要有 `powershell.exe`。
- **导入的文件都放在 Assets 根目录**：源文件夹的结构不会保留，所以加入文件夹内含有子文件夹，而不同子文件夹的同名文件会被判为冲突，只导入其中一个。虽然符合题目要求，但值得修复；可以改成用完整路径作为事件路径，而不只是文件名。
- **更早版本的FMOD未测试兼容性。**
- **不在处理范围内**：
  - 不修改已存在的 Event，例如替换音频。
  - 不把 `_01`、`_02` 这类变体合并成 Multi Instrument。按命名规则，这样的文件本身就不合法。

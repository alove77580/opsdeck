# 第三方开源素材与署名说明（THIRD-PARTY-ASSETS）

本插件 `ide-arcade` 的 `public/assets/` 目录仅包含经过逐项许可证核验的开源视觉与音效素材，以及本项目原创程序化合成的兜底背景音乐与短音效（离线就绪，共 166 个素材文件 + `manifest.json` + `audio/audio_manifest.json`，总计约 **3.06 MB / 2.91 MiB**）。所有 SVG 仅执行无损 XML 清理（移除声明、注释、编辑器元数据与未使用的命名空间），**未改动任何路径坐标**。

---

## 需强制署名的素材（CC BY / CC BY-SA）

### 1. 五子棋 / 围棋木纹棋盘与写实棋子（CC BY-SA 4.0）
- **来源仓库**：https://github.com/atarnowsky/go-assets
- **作者**：Andreas Tarnowsky（Copyright © 2016）
- **许可证**：[Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)](https://creativecommons.org/licenses/by-sa/4.0/)（已核验仓库根目录 `LICENSE` 与 `README.md`）
- **使用文件**：
  - `public/assets/gomoku/stone_black.png`（原 `images/stones/style_a/128x128/black_00.png`，128×128 RGBA）
  - `public/assets/gomoku/stone_white.png`（原 `images/stones/style_a/128x128/white_00.png`，128×128 RGBA）
  - `public/assets/gomoku/board_wood_light.jpg`（由原 `images/board/wood_1024.jpg` 缩放为 768×768 JPEG q=82 渐进式以控制离线体积）
- **署名声明**：
  > 本项目五子棋/围棋部分图像素材来自 [go-assets](https://github.com/atarnowsky/go-assets)（作者 Andreas Tarnowsky），依据 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 许可使用。本目录中对 `board_wood_light.jpg` 进行了尺寸缩放与压缩，如对素材本身进行再分发与改编，需遵循相同许可方式（ShareAlike）。
- **选型说明**：相较 `SabakiHQ/theme-photorealistic` 的 68×68 / 67×67 像素棋子，`go-assets` 的 128×128 `style_a` 蛤壳白子与云子黑子在高分屏下更清晰细腻，因此未拷贝 `SabakiHQ/theme-photorealistic`。

### 2. 中国象棋木质立体棋子（CC BY 4.0）
- **来源仓库**：https://github.com/Kadagaden/chess-pieces
- **子目录**：`xiangqi_gmchess_style_wood`（gmchess 棋子风格的矢量 SVG 重制版，繁体字：帥/仕/相/馬/車/炮/兵、將/士/象/馬/車/砲/卒）
- **作者**：Kadagaden
- **许可证**：[Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)（已核验仓库根目录 `LICENSE.txt` 与 `README.md`）
- **使用文件**：
  - `public/assets/xiangqi/wood/r_k.svg`、`r_a.svg`、`r_e.svg`、`r_h.svg`、`r_r.svg`、`r_c.svg`、`r_p.svg`
  - `public/assets/xiangqi/wood/b_k.svg`、`b_a.svg`、`b_e.svg`、`b_h.svg`、`b_r.svg`、`b_c.svg`、`b_p.svg`
  - （文件名映射：`red/black_bishop` → `e`，`knight` → `h`，`rook` → `r`）
- **署名声明**：
  > 本项目中国象棋木质棋子 SVG 来自 [Kadagaden/chess-pieces](https://github.com/Kadagaden/chess-pieces)（`xiangqi_gmchess_style_wood`），依据 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可使用。

---

## 公有领域 / CC0 1.0 素材（无需强制署名，在此保留完整来源记录）

### 3. 扑克牌（52 张标准牌 + 2 张牌背，CC0 1.0）
- **来源仓库**：https://github.com/letele/playing-cards
- **原始图形来源**：Adrian Kennard (RevK) SVG playing cards（https://www.me.uk/cards/）
- **许可证**：[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)（已核验仓库根目录 `LICENSE`）
- **使用文件**：
  - `public/assets/cards/{spade,heart,club,diamond}_{3..15}.svg`（共 52 张；11=J、12=Q、13=K、14=A、15=2）
  - `public/assets/cards/back_dark.svg`（原 `assets/B-1.svg`）
  - `public/assets/cards/back_classic.svg`（原 `assets/B-2.svg`）
- **改动与选型说明**：
  - 移除 `spade_14.svg`（黑桃 A）内嵌的二维码路径与 `www.me.uk/cards/` 文本水印；将 `preserveAspectRatio="none"` 统一调整为 `xMidYMid meet` 以防止拉伸变形。
  - 未使用 `hayeah/playing-cards-assets`（MIT，但 54 张原始 SVG 达 8.2 MB）与 `AustinGabriel/Public-Domain-and-CC0-Playing-Cards` 整套 SVG（6.1 MB），以便在保持纯矢量高清画质的同时将总离线体积控制在 2.5 MB 以内。

### 4. 扑克牌大小王（2 张，CC0 1.0）
- **来源仓库**：https://github.com/AustinGabriel/Public-Domain-and-CC0-Playing-Cards
- **许可证**：[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)（已核验仓库根目录 `LICENSE` 与 `README.md`）
- **使用文件**：
  - `public/assets/cards/joker_black.svg`（原 `svg cards/card fronts/jokers/black joker.svg`）
  - `public/assets/cards/joker_red.svg`（原 `svg cards/card fronts/jokers/red joker.svg`）
- **改动说明**：为卡片白色底板补加细深色描边（`stroke:#222;stroke-width:4`），并将 `preserveAspectRatio` 调整为 `xMidYMid meet`。

### 5. 麻将牌面（浅色与暗黑两套，各 36 张，CC0 1.0）
- **来源仓库**：https://github.com/FluffyStuff/riichi-mahjong-tiles
- **许可证**：[CC0 1.0 Universal / Public Domain](https://creativecommons.org/publicdomain/zero/1.0/)（已核验仓库根目录 `LICENSE.md` 与 `README.md`）
- **使用文件**：
  - `public/assets/mahjong/light/`（源自 `Regular/`）与 `public/assets/mahjong/dark/`（源自 `Black/`）
  - `0.svg`–`8.svg`：一万–九万（Man1–Man9）
  - `9.svg`–`17.svg`：一筒–九筒（Pin1–Pin9）
  - `18.svg`–`26.svg`：一条–九条（Sou1–Sou9）
  - `27.svg`：东（Ton）、`28.svg`：南（Nan）、`29.svg`：西（Shaa）、`30.svg`：北（Pei）
  - `31.svg`：红中（Chun）、`32.svg`：发财（Hatsu）、`33.svg`：白板（Haku，本身为透明空白叠加层）
  - `front.svg`（牌面底板）、`back.svg`（牌背）
- **渲染提示**：`0.svg`–`33.svg` 为透明牌面图案层，渲染时须先绘制同主题的 `front.svg` 作为底板再叠加牌面图案（白板即空图案叠加 `front.svg`）。

### 6. 中国象棋扁平矢量棋子（简体字，CC0 1.0）
- **来源仓库**：https://github.com/hartwork/xiangqi-setup
- **子目录**：`xiangqi_setup/themes/pieces/ccbridge_3_0_beta4_default_preview_remake`
- **作者**：Sebastian Pipping（字形轮廓源自 Noto Sans T Chinese Medium）
- **许可证**：[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)（已核验该主题独立 `LICENSE.json`；**未拷贝**仓库中任何 AGPL-3.0+ Python 代码，亦**未使用**标记为 `non-commercial` 的 `latex_xqlarge_*` 主题）
- **使用文件**：
  - `public/assets/xiangqi/flat/{r,b}_{k,a,e,h,r,c,p}.svg`（共 14 枚，简体字；红方仕显示为“士”）
- **改动说明**：原 SVG 缺少 `viewBox`，已依据其 `width="56.568542"` 与 `height="56.568542"` 补全 `viewBox="0 0 56.568542 56.568542"` 以确保等比缩放。

### 7. 中国象棋落子与吃子音效（CC0 1.0）
- **来源仓库**：https://github.com/MeldrumJon/Xiangqi
- **原始音效来源**：KaterinaGalasova's board game sounds（https://freesound.org/people/KaterinaGalasova/sounds/461931/）
- **许可证**：[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)（仓库 `README.md` 声明图像与音效资源采用 CC0 1.0，实际存放于仓库 `res/` 目录；**未拷贝**任何 GPL-2.0 源代码）
- **使用文件**：
  - `public/assets/sfx/chess_move.mp3`（由 `res/move.wav` 转码，单声道 44.1 kHz 96 kbps MP3）
  - `public/assets/sfx/chess_capture.mp3`（由 `res/capture.wav` 转码，单声道 44.1 kHz 96 kbps MP3）

### 8. 原创程序化合成兜底背景音乐与音效（CC0 1.0 / 本项目原创）
- **来源**：本项目原创编写的零第三方依赖 Python（`math` / `random` / `struct` / `wave`）物理建模与谐波合成器生成，并由 `ffmpeg`（`libmp3lame`）编码为单声道 44.1 kHz MP3。未采样、未引用、未包含任何第三方受版权保护的录音或旋律。
- **许可证**：[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)（项目原创放弃版权限制，可自由再分发与修改）
- **使用文件**（`public/assets/audio/`，共 6 个文件，合计 `545,205` 字节 / `532.4 KiB` / `0.52 MiB`）：
  - `ddz_bgm_normal.mp3`（`144,423` bytes，`24.000s`，44.1 kHz 单声道 48 kbps）：120 BPM F 大调五声 12 小节轻快木琴/拨弦循环（`loop: true`, `gain: 0.9`）
  - `ddz_bgm_tense.mp3`（`104,324` bytes，`12.973s`，44.1 kHz 单声道 64 kbps）：148 BPM D 小调紧凑悬疑循环（`loop: true`, `gain: 0.92`）
  - `xq_bgm.mp3`（`140,975` bytes，`23.415s`，44.1 kHz 单声道 48 kbps）：82 BPM D 五声古筝/竹笛古风循环（`loop: true`, `gain: 0.85`）
  - `mj_bgm.mp3`（`107,120` bytes，`17.778s`，44.1 kHz 单声道 48 kbps）：108 BPM G 五声竹韵木琴轻快循环（`loop: true`, `gain: 0.85`）
  - `sfx_sprite.mp3`（`47,692` bytes，`3.900s`，44.1 kHz 单声道 96 kbps）：合成音效切片（单位：秒），含 `chessCheck`（`0.00–0.85s`，双响铜锣警示）、`ddz_win`（`1.00–2.45s`，胜利短乐）、`ddz_lose`（`2.60–3.78s`，轻诙谐失败短乐），切片间均保留完全静音间隔（peak `0.00000`）
  - `audio_manifest.json`（`671` bytes）：`schemaVersion: 1`，`version: "1.0.0-builtin"`
- **私有音频包边界说明**：开源内置清单故意不包含 `chat_*`、`xq_capture`、`xq_check`、`mj_*`、`ddz_single_*` 等真人/角色语音事件 ID；未安装私有包时自动回退至现有开源音效与内置合成提示音。如需启用自定义语音包，请按 `audio-event-spec.json` 准备本地合法素材，并使用 `scripts/build-audio-pack.mjs` 打包为 `arcade-audio` 资源包（支持自托管或本机 IndexedDB 直接导入）。

---

## 目录体积统计

| 目录 | 文件数 | 大小 | 许可证 |
| --- | ---: | ---: | --- |
| `public/assets/cards/` | 56 | 581.9 KB | CC0-1.0 |
| `public/assets/mahjong/light/` | 36 | 459.6 KB | CC0-1.0 |
| `public/assets/mahjong/dark/` | 36 | 459.1 KB | CC0-1.0 |
| `public/assets/gomoku/` | 3 | 143.9 KB | CC-BY-SA-4.0 |
| `public/assets/xiangqi/flat/` | 14 | 26.6 KB | CC0-1.0 |
| `public/assets/xiangqi/wood/` | 14 | 737.2 KB | CC-BY-4.0 |
| `public/assets/sfx/` | 2 | 12.6 KB | CC0-1.0 |
| `public/assets/manifest.json` | 1 | 31.2 KB | — |
| `public/assets/audio/` | 6 | 532.4 KiB (545.2 KB) | CC0-1.0（原创合成） |
| **合计** | **168** | **2.91 MiB (3.06 MB)** | — |

---

## 外部离线资源包说明（不随插件仓库提交）

以下资源不属于 `public/assets/` 目录，**不计入上方目录体积统计**，亦不随本插件仓库提交或打入 `.opsp` 安装包。

### 斗地主（`ddz`）离线资源包 — Midnight-Parlor
- **来源仓库**：https://github.com/Forever-XK/Midnight-Parlor （`main` 分支，V2.0.0）
- **许可证**：[Mozilla Public License 2.0 (MPL-2.0)](https://www.mozilla.org/en-US/MPL/2.0/)（上游仓库 `README.md` 另附非商业学习提示：`仅供学习交流，请勿用于商业用途`）
- **隔离边界与体积**：
  - `plugins-v2/ide-arcade` 的 `.opsp` 插件包硬上限为 `32 MiB`，而上游 `public/` + `Sound/` 静态资源共约 **87.47 MB / 537 个文件**（含 4 套未压缩 WAV BGM、语音、透明 WebM 特效、字体、角色立绘与牌面）。
  - 本仓库与 `.opsp` 包内 **零提交、零打包** 任何来自 `Midnight-Parlor` 的音画素材或构建产物。
  - 资源包通过 `scripts/build-ddz-pack.mjs` 在本机从上游仓库构建（1:1 原样保留原始文件，不做转码压缩），生成无压缩 STORED ZIP 与 `manifest.json`（`schemaVersion: 1`, `packId: "ddz"`），独立挂载至飞牛静态目录 `/plugin-packs/ddz/`，由桌面端宿主按需下载、校验并隔离托管至 `/packs/ddz/`。
- **界面改动与署名保留说明**：
  - 构建适配层在 UI 样式覆写中移除了牌桌中央半透明水印（`src/dph.css` 中 `.dph-table-surface::after` 的 `Github@Forever_XK 仅供学习交流`）；
  - 上游 `LICENSE`（MPL-2.0）文件与本开源署名说明完整保留，未移除上游版权许可文件。

### 坦克大战（`tank`）离线资源包 — battle-city

- **来源仓库**：https://github.com/feichao93/battle-city，固定提交 `86c41c8c3c49cd27255bcf63167091d1061801fa`（v0.4.0）。
- **许可证**：MIT；上游版权标注为 `Copyright (c) 2026 feichao93`。构建包内保留上游 `LICENSE`。
- **构建与分发**：`scripts/build-tank-pack.mjs` 在本机拉取固定提交并应用本项目的地图、联机与界面补丁，生成独立的无压缩资源包；上游源码与音画资源不进入插件 `.opsp`。
- **玩法边界**：1–2 人使用经典 13×13 关卡，3–5 人使用扩编 17×15 地图；旧版内置 `tankbattle.js` 已移除。

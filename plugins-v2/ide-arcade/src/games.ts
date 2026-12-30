export type ThemeKey = "vscode" | "idea" | "design" | "jsdesign";
export type MatchOutcome = "win" | "loss" | "draw";

export interface GameManifestItem {
  key: string;
  script: string;
  factoryName: string;
  initGenerator?: string;
  title: string;
  short: string;
  soloOnly?: boolean;
  standaloneWindow?: boolean;
  maxPlayers: number;
  themeFiles: Record<ThemeKey, string>;
}

export const GAMES_MANIFEST: readonly GameManifestItem[] = [
  {
    key: "gomoku",
    script: "gomoku.js",
    factoryName: "createGomoku",
    title: "五子棋 (15×15)",
    short: "五子棋",
    maxPlayers: 2,
    themeFiles: { vscode: "gomoku.ts", idea: "GomokuService.java", design: "Gomoku_Board_15x15", jsdesign: "画板1_网格布局" }
  },
  {
    key: "xiangqi",
    script: "xiangqi.js",
    factoryName: "createXiangqi",
    title: "中国象棋",
    short: "中国象棋",
    maxPlayers: 2,
    themeFiles: { vscode: "xiangqi.ts", idea: "XiangqiEngine.java", design: "Xiangqi_Grid_9x10", jsdesign: "画板2_宫格卡片" }
  },
  {
    key: "junqi",
    script: "junqi.js",
    factoryName: "createJunqi",
    initGenerator: "generateJunqiBoard",
    title: "军棋翻棋",
    short: "军棋翻棋",
    maxPlayers: 2,
    themeFiles: { vscode: "junqi.ts", idea: "JunqiController.java", design: "Junqi_Layout_5x10", jsdesign: "画板3_状态矩阵" }
  },
  {
    key: "weiqi",
    script: "weiqi.js",
    factoryName: "createWeiqi",
    title: "围棋 (9×9)",
    short: "围棋 9x9",
    maxPlayers: 2,
    themeFiles: { vscode: "weiqi.ts", idea: "WeiqiSolver.java", design: "Weiqi_Canvas_9x9", jsdesign: "画板4_点阵规范" }
  },
  {
    key: "game2048",
    script: "game2048.js",
    factoryName: "create2048",
    title: "2048",
    short: "2048",
    maxPlayers: 2,
    themeFiles: { vscode: "grid2048.ts", idea: "Grid2048Service.java", design: "Grid_2048_Tokens", jsdesign: "画板5_色阶演示" }
  },
  {
    key: "doudizhu",
    script: "doudizhu.js",
    factoryName: "createDoudizhu",
    initGenerator: "generateDoudizhuDeal",
    title: "斗地主",
    short: "斗地主",
    maxPlayers: 3,
    themeFiles: { vscode: "doudizhu.ts", idea: "DoudizhuHandler.java", design: "Card_Table_Desktop", jsdesign: "画板6_卡片交互" }
  },
  {
    key: "mahjong",
    script: "mahjong.js",
    factoryName: "createMahjong",
    initGenerator: "generateMahjongDeal",
    title: "麻将",
    short: "麻将",
    maxPlayers: 4,
    themeFiles: { vscode: "mahjong.ts", idea: "MahjongEngine.java", design: "Mahjong_Table_4P", jsdesign: "画板7_麻将组件" }
  },
  {
    key: "match3",
    script: "match3.js",
    factoryName: "createMatch3",
    title: "消消乐",
    short: "消消乐",
    soloOnly: true,
    maxPlayers: 1,
    themeFiles: { vscode: "match3.ts", idea: "Match3Solver.java", design: "Match3_Grid_8x8", jsdesign: "画板8_色彩矩阵" }
  },
  {
    key: "drawguess",
    script: "drawguess.js",
    factoryName: "createDrawGuess",
    initGenerator: "generateDrawGuessInit",
    title: "你画我猜",
    short: "你画我猜",
    maxPlayers: 6,
    themeFiles: { vscode: "drawguess.ts", idea: "CanvasSketch.java", design: "Wireframe_Sketch", jsdesign: "画板9_手绘草图" }
  },
  {
    key: "minesweeper",
    script: "minesweeper.js",
    factoryName: "createMinesweeper",
    initGenerator: "generateMinesweeperBoard",
    title: "扫雷",
    short: "扫雷",
    maxPlayers: 2,
    themeFiles: { vscode: "minesweeper.ts", idea: "MinesweeperGrid.java", design: "Grid_Minesweeper", jsdesign: "画板10_扫雷矩阵" }
  },
  {
    key: "spider",
    script: "spider.js",
    factoryName: "createSpider",
    title: "蜘蛛纸牌",
    short: "蜘蛛纸牌",
    soloOnly: true,
    maxPlayers: 1,
    themeFiles: { vscode: "spider.ts", idea: "SpiderSolitaire.java", design: "Card_Spider_10Col", jsdesign: "画板11_蜘蛛纸牌" }
  },
  {
    key: "parkour",
    script: "parkour.js",
    factoryName: "createParkour",
    title: "天天酷跑",
    short: "天天酷跑",
    soloOnly: true,
    maxPlayers: 1,
    themeFiles: { vscode: "parkour.ts", idea: "ParkourRunner.java", design: "Proto_Parkour", jsdesign: "画板12_天天酷跑" }
  },
  {
    key: "cs_shooter",
    script: "cs_shooter.js",
    factoryName: "createCsShooter",
    title: "CS 枪击 (3A)",
    short: "CS 枪击",
    soloOnly: true,
    standaloneWindow: true,
    maxPlayers: 1,
    themeFiles: { vscode: "cs_shooter.ts", idea: "TacticalShooter.java", design: "Proto_FPS_Canvas", jsdesign: "画板13_CS枪击" }
  },
  {
    key: "bomberman",
    script: "bomberman.js",
    factoryName: "createBomberman",
    title: "Q版泡泡堂",
    short: "泡泡堂",
    maxPlayers: 4,
    themeFiles: { vscode: "bomberman.ts", idea: "BubbleArena.java", design: "Grid_Bubble_Arena", jsdesign: "画板14_泡泡堂" }
  },
  {
    key: "goldminer",
    script: "goldminer.js",
    factoryName: "createGoldMiner",
    title: "黄金矿工",
    short: "黄金矿工",
    maxPlayers: 2,
    themeFiles: { vscode: "goldminer.ts", idea: "MinerEngine.java", design: "Proto_GoldMiner", jsdesign: "画板15_黄金矿工" }
  },
  {
    key: "fireice",
    script: "fireice.js",
    factoryName: "createFireIce",
    title: "森林冰火人",
    short: "冰火人",
    maxPlayers: 2,
    themeFiles: { vscode: "fireice.ts", idea: "TwinTemple.java", design: "Proto_TwinTemple", jsdesign: "画板16_冰火人" }
  },
  {
    key: "tankbattle",
    script: "tankbattle.js",
    factoryName: "createTankBattle",
    title: "经典坦克大战",
    short: "坦克大战",
    maxPlayers: 2,
    themeFiles: { vscode: "tankbattle.ts", idea: "TankBattalion.java", design: "Grid_TankBattle", jsdesign: "画板17_坦克大战" }
  },
  {
    key: "pvz",
    script: "pvz.js",
    factoryName: "createPvz",
    title: "植物大战僵尸",
    short: "植物僵尸",
    soloOnly: true,
    maxPlayers: 1,
    themeFiles: { vscode: "pvz.ts", idea: "LawnDefense.java", design: "Proto_LawnDefense", jsdesign: "画板18_植物僵尸" }
  },
  {
    key: "slither",
    script: "slither.js",
    factoryName: "createSlither",
    title: "贪吃蛇大作战",
    short: "贪吃蛇",
    maxPlayers: 4,
    themeFiles: { vscode: "slither.ts", idea: "SerpentArena.java", design: "Proto_SlitherArena", jsdesign: "画板19_贪吃蛇" }
  }
];

export const GAMES_BY_KEY: Record<string, GameManifestItem> = Object.fromEntries(
  GAMES_MANIFEST.map((g) => [g.key, g])
);

export type OnlineGroupKey = "solo" | "duo" | "multi";

export function isOnlineSupported(gameKey: string): boolean {
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta) return false;
  return !meta.soloOnly && meta.maxPlayers >= 2;
}

export function getOnlineGroupKey(gameKey: string): OnlineGroupKey {
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta || meta.soloOnly || meta.maxPlayers < 2) return "solo";
  if (meta.maxPlayers === 2) return "duo";
  return "multi";
}

export function getPlayerRangeLabel(gameKey: string): string {
  if (gameKey === "lounge") return "2–6 人";
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta || meta.soloOnly || meta.maxPlayers <= 1) return "单人";
  if (meta.maxPlayers === 2) return "2 人";
  return `2–${meta.maxPlayers} 人`;
}

export function getOnlineGroupLabel(gameKey: string): string {
  if (gameKey === "lounge") return "闲聊大厅";
  const meta = GAMES_BY_KEY[gameKey];
  if (!meta || meta.soloOnly || meta.maxPlayers < 2) return "纯单机";
  if (meta.maxPlayers === 2) return "双人对战";
  if (meta.maxPlayers === 3) return "3 人局";
  if (meta.maxPlayers === 4) return "4 人局";
  return `最多 ${meta.maxPlayers} 人`;
}

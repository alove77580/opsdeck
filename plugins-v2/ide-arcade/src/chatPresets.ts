export const LOUNGE_GAME_KEY = 'lounge'
export const LOUNGE_GAME_TITLE = '开发研讨室'
export const LOUNGE_MAX_PLAYERS = 6

export type TauntCategoryKey = 'urge' | 'smug' | 'blame' | 'vibe' | 'ddz' | 'xq'

export interface TauntCategoryMeta {
  key: TauntCategoryKey
  label: string
}

export interface TauntPreset {
  quickId: string
  category: TauntCategoryKey
  text: string
}

export const TAUNT_CATEGORIES: readonly TauntCategoryMeta[] = [
  { key: 'urge', label: '催促' },
  { key: 'smug', label: '得意' },
  { key: 'blame', label: '甩锅' },
  { key: 'vibe', label: '氛围' },
  { key: 'ddz', label: '斗地主' },
  { key: 'xq', label: '象棋' }
]

export const TAUNT_PRESETS: readonly TauntPreset[] = [
  { quickId: 'urge_1', category: 'urge', text: '等花儿都谢了 🌼' },
  { quickId: 'urge_2', category: 'urge', text: '老板查岗了？快点呀！' },
  { quickId: 'urge_3', category: 'urge', text: '这步算得比需求评审还久' },
  { quickId: 'urge_4', category: 'urge', text: '泡杯茶回来你下好了吗' },

  { quickId: 'smug_1', category: 'smug', text: '就这？我单手都能赢 😎' },
  { quickId: 'smug_2', category: 'smug', text: '承让承让，手滑赢了' },
  { quickId: 'smug_3', category: 'smug', text: '这操作写进简历不过分吧' },
  { quickId: 'smug_4', category: 'smug', text: '建议回新手村热热身' },

  { quickId: 'blame_1', category: 'blame', text: '网不好，这把不算！' },
  { quickId: 'blame_2', category: 'blame', text: '刚才键盘自己动了' },
  { quickId: 'blame_3', category: 'blame', text: '大哥轻点，给条活路 🙏' },
  { quickId: 'blame_4', category: 'blame', text: '我在让着你，信我' },

  { quickId: 'vibe_1', category: 'vibe', text: '键盘越响，代码越假' },
  { quickId: 'vibe_2', category: 'vibe', text: '嘘——后面好像有人！' },
  { quickId: 'vibe_3', category: 'vibe', text: '最后一把就干活（第8次）' },
  { quickId: 'vibe_4', category: 'vibe', text: '赢了这局准点下班' },

  { quickId: 'ddz_1', category: 'ddz', text: '快点呀，等得咖啡都凉了' },
  { quickId: 'ddz_2', category: 'ddz', text: '你这牌出得，简直绝了' },
  { quickId: 'ddz_3', category: 'ddz', text: '别吵啦，认真算牌！' },
  { quickId: 'ddz_4', category: 'ddz', text: '队友给力，稳住别浪' },
  { quickId: 'ddz_5', category: 'ddz', text: '炸得漂亮，再加一把劲' },
  { quickId: 'ddz_6', category: 'ddz', text: '别走，再来最后一局！' },

  { quickId: 'xq_1', category: 'xq', text: '落子无悔，请吧' },
  { quickId: 'xq_2', category: 'xq', text: '好棋好棋，佩服' },
  { quickId: 'xq_3', category: 'xq', text: '小心啦，要将军抽车咯' },
  { quickId: 'xq_4', category: 'xq', text: '这步走得妙啊！' }
]

export const TAUNTS_BY_ID: Record<string, TauntPreset> = Object.fromEntries(
  TAUNT_PRESETS.map((item) => [item.quickId, item])
)

export const AI_REPLIES_BY_CATEGORY: Record<TauntCategoryKey | 'custom' | 'text', readonly string[]> = {
  urge: [
    '别催别催，CPU 已经在冒烟了',
    '正在枚举未来 100 步，稍等 0.3 秒',
    '你催得越急，我算得越认真'
  ],
  smug: [
    '刚才那是热身，下一手看我的！',
    '别得意太早，我胜率模型还没发力',
    '记录在案，下局加倍奉还'
  ],
  blame: [
    '放心，局域网延迟我替你背锅',
    '要不这手算你手滑，重来？',
    '行行行，这波我收着点力'
  ],
  vibe: [
    '检测到工位后方安全，继续摸鱼',
    '我替你敲了两下空格，显得很忙',
    '这把赢了就算你今天需求做完'
  ],
  ddz: [
    '这把牌路清晰，看我反手一个春天',
    '别慌，我手里还藏着大杀器呢',
    '再来一局？先让我把咖啡续上'
  ],
  xq: [
    '好棋！容我长考三秒应对',
    '兵来将挡，咱们楚河汉界见分晓',
    '承让承让，这步确实暗藏杀机'
  ],
  custom: [
    '收到你的灵魂发言，但我选择默默反杀',
    '这话挺有水平，建议写进周报',
    '哼，嘴强王者？盘面上见真章！'
  ],
  text: [
    'AI 正在专注思考，顺便给你点个赞',
    '收到！不过我只会下棋和嘴炮',
    '聊归聊，可别忘了轮到你了'
  ]
}

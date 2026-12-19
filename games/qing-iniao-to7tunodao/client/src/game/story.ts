// 青い鳥と7つの島 — 物語データとゲームエンジン（純粋関数だけ。自己テストからも読む）

export type CompanionId = "mimi" | "ho" | "pon";
export type SpeakerId =
  | "sora" | "mimi" | "ho" | "pon" | "gray" | "kame" | "tsubaki" | "kage" | "nar";
export type GameKind =
  | "timing1" | "memory" | "deduction" | "quiz" | "catch" | "pairs" | "timingFinal";
export type EndingId =
  | "true" | "normal" | "mimi" | "ho" | "pon" | "bad_gray" | "bad_alone" | "king";

export interface Effects {
  flags?: string[];
  items?: string[];
  affection?: Partial<Record<CompanionId, number>>;
  join?: CompanionId;
  final?: string;
}

export interface Cond {
  flag?: string;
  notFlag?: string;
  item?: string;
  companion?: CompanionId;
  minFeathers?: number;
  minClears?: number;
}

export interface Option {
  label: string;
  sub?: string;
  next: string;
  effects?: Effects;
  cond?: Cond;
}

export type Node =
  | { kind: "say"; id: string; island: number; who: SpeakerId; text: string; next: string; cond?: Cond }
  | { kind: "choice"; id: string; island: number; prompt: string; options: Option[] }
  | {
      kind: "game"; id: string; island: number; game: GameKind; title: string; howto: string;
      successNext: string; failNext: string; successEffects?: Effects; failEffects?: Effects;
    }
  | { kind: "map"; id: string; island: number; next: string }
  | { kind: "ending"; id: string; island: number };

export interface HistoryEntry {
  island: number;
  label: string;
}

export interface RunState {
  nodeId: string;
  flags: string[];
  items: string[];
  affection: Record<CompanionId, number>;
  joined: CompanionId[];
  feathers: number;
  history: HistoryEntry[];
  finalChoice: string | null;
  startedAt: string;
}

export interface Meta {
  clears: number;
  endings: Partial<Record<EndingId, { date: string; feathers: number }>>;
  visited: string[];
  totalFeathers: number;
}

export const SPEAKERS: Record<SpeakerId, string> = {
  sora: "ソラ",
  mimi: "ミミ",
  ho: "ホー博士",
  pon: "ポン",
  gray: "グレイ",
  kame: "カメじい",
  tsubaki: "ツバキ",
  kage: "影のソラ",
  nar: "",
};

export const COMPANIONS: Record<CompanionId, { name: string; desc: string }> = {
  mimi: { name: "ミミ", desc: "ほしふる島のうさぎ。星あつめが大好き" },
  ho: { name: "ホー博士", desc: "としょかん島のふくろう。物知り" },
  pon: { name: "ポン", desc: "まつり島のたぬき。たからさがしが得意" },
};

export const ISLANDS: Record<number, { name: string; desc: string }> = {
  1: { name: "はじまりの島", desc: "大きな木と、カメじいの島" },
  2: { name: "ほしふる島", desc: "夜になると星が降る島" },
  3: { name: "としょかん島", desc: "本でできた塔の島" },
  4: { name: "まつり島", desc: "一年中お祭りの島" },
  5: { name: "かぜの島", desc: "風車と強い風の島" },
  6: { name: "かがみの島", desc: "静かな鏡の門の島" },
  7: { name: "さいごの島", desc: "灰色のカラス、グレイの島" },
};

export const ITEMS: Record<string, { name: string; desc: string }> = {
  fue: { name: "風の笛", desc: "吹くと風が味方してくれる" },
  nuts: { name: "木の実", desc: "香ばしくておいしい。誰か喜ぶかも" },
  map: { name: "古い地図", desc: "7つの島の秘密が描かれている" },
  book: { name: "知恵の本", desc: "なぞなぞの答えも載っている" },
  letter: { name: "グレイへの手紙", desc: "ツバキから預かった、届かなかった手紙" },
  gold: { name: "金の羽根", desc: "鏡の裏に隠されていた伝説の羽根" },
};

export interface Ending {
  id: EndingId;
  title: string;
  kind: string;
  hint: string;
  epilogue: string[];
}

export const ENDINGS: Ending[] = [
  {
    id: "true",
    title: "虹の橋",
    kind: "真エンディング",
    hint: "羽根を6枚以上集め、影を受け入れ、手紙を渡し、仲間と心を通わせて、みんなで歌う",
    epilogue: [
      "ソラと仲間たちの歌が、灰色の空に響いた。グレイは震える声で、そっと歌に加わった。",
      "7枚の虹の羽根が舞い上がり、島から島へ、大きな虹の橋がかかった。",
      "「おれも…渡っていいのか」グレイの目に、初めて色が戻った。",
      "青い鳥と仲間たちは、虹の橋を渡って、新しい空へ飛び立った。",
    ],
  },
  {
    id: "normal",
    title: "朝の海",
    kind: "通常エンディング",
    hint: "さいごの島までたどり着き、旅を終える",
    epilogue: [
      "嵐が去り、空に薄く虹がかかった。完璧じゃないけれど、確かに色が戻ってきた。",
      "グレイは遠くで小さくうなずいて、灰色の島へ帰っていった。",
      "ソラは朝の海の上を飛んだ。旅の終わりは、新しい旅の始まりだった。",
    ],
  },
  {
    id: "mimi",
    title: "星あつめの約束",
    kind: "仲間エンディング",
    hint: "ミミと仲良くなって、旅を続ける",
    epilogue: [
      "「ねえソラ、約束だよ。全部終わったら、一緒に星を見ようって」",
      "ソラとミミは、ほしふる島の丘で、降るような星空を見上げた。",
      "ミミがつけた星の名前を、ソラは全部覚えていた。二人の星あつめは、まだ始まったばかり。",
    ],
  },
  {
    id: "ho",
    title: "知恵の塔",
    kind: "仲間エンディング",
    hint: "ホー博士と仲良くなって、旅を続ける",
    epilogue: [
      "ホー博士は塔のてっぺんに、新しい本を一冊置いた。題名は『青い鳥の旅』。",
      "「知識は、誰かと分け合ってこそじゃ」博士は嬉しそうに笑った。",
      "ソラはときどき塔を訪ねて、旅の話を聞かせる。それが二人の約束になった。",
    ],
  },
  {
    id: "pon",
    title: "たからさがしの旅",
    kind: "仲間エンディング",
    hint: "ポンと仲良くなって、旅を続ける",
    epilogue: [
      "「へへ、次はどんなたからが待ってるかねえ」ポンは地図を広げて目を輝かせた。",
      "ソラとポンのたからさがしは、島から島へ、笑い声と一緒に続いていく。",
      "本当のたからは、きっとこの旅そのものだ。ポンはまだ気づいていないけれど。",
    ],
  },
  {
    id: "bad_gray",
    title: "灰色の空",
    kind: "バッドエンディング",
    hint: "羽根が少ないまま逃げる、戦いに負ける、など",
    epilogue: [
      "灰色の空は、そのまま灰色だった。虹の羽根は、風に散って見えなくなった。",
      "ソラは巣に帰った。でも夜になると、遠くの島の夢を見る。",
      "もう一度飛べる日が、きっと来る。…その日まで、あと少し。",
    ],
  },
  {
    id: "bad_alone",
    title: "ひとりぼっちの巣",
    kind: "バッドエンディング",
    hint: "誰とも旅をせず、ひとりで歌う、逃げる、など",
    epilogue: [
      "ひとりの歌は、灰色の空に吸い込まれて消えた。",
      "ソラは巣に帰った。広い空の下で、羽根をたたんで小さくなった。",
      "誰かと一緒なら、違ったかもしれない。そんな夜が、静かに過ぎていった。",
    ],
  },
  {
    id: "king",
    title: "7つの島の王さま",
    kind: "隠しエンディング",
    hint: "2周目、かがみの島で金の羽根を見つけて、グレイの前でかざす",
    epilogue: [
      "金の羽根が光った瞬間、7つの島の鐘が一斉に鳴った。",
      "「伝説の王の羽根…！」グレイは深く頭を下げた。島々の鳥たちが集まってくる。",
      "青い鳥ソラは、7つの島の王さまになった。でも王さまの仕事は、みんなと歌うことだった。",
    ],
  },
];

const say = (
  id: string, island: number, who: SpeakerId, text: string, next: string, cond?: Cond,
): Node => ({ kind: "say", id, island, who, text, next, cond });

const choice = (id: string, island: number, prompt: string, options: Option[]): Node => ({
  kind: "choice", id, island, prompt, options,
});

export const NODES: Record<string, Node> = {};
function add(...nodes: Node[]) {
  for (const n of nodes) NODES[n.id] = n;
}

// ---------- プロローグ＆1島目 はじまりの島 ----------
add(
  say("p01", 1, "nar", "嵐の夜が明けた。空にかかっていた虹が、消えていた。", "p02"),
  say("p02", 1, "sora", "虹の羽根が、ぜんぶ飛んでっちゃった…。", "p03"),
  say("p03", 1, "nar", "虹は7枚の羽根でできている。羽根は7つの島に散らばった。青い鳥ソラの旅が始まる。", "i1_01"),
  say("i1_01", 1, "kame", "おお、ソラ。昨日の嵐はすごかったのう。", "i1_02"),
  say("i1_02", 1, "sora", "じいさん、ぼく、羽根を集めに行くよ。7つの島を回るんだ。", "i1_03"),
  say("i1_03", 1, "kame", "ほほう。じゃが、お前さんはまだ風乗りが下手じゃろう。", "i1_04"),
  say("i1_04", 1, "kame", "旅立ちの前に、ひとつ持っていきなさい。", "i1_c1"),
  choice("i1_c1", 1, "旅立ちの前に、ひとつ選ぼう", [
    { label: "風の笛をもらう", sub: "吹くと風が味方する", next: "i1_a1", effects: { items: ["fue"] } },
    { label: "木の実をもらう", sub: "旅のおやつに", next: "i1_a2", effects: { items: ["nuts"] } },
    { label: "何ももらわない", sub: "身軽な旅がいい", next: "i1_a3", effects: { flags: ["kokoro"] } },
  ]),
  say("i1_a1", 1, "kame", "その笛は、風と話すためのものじゃ。大事にしなさい。", "i1_05"),
  say("i1_a2", 1, "kame", "腹が減っては戦はできぬ。…いや、旅もできぬ。", "i1_05"),
  say("i1_a3", 1, "kame", "ほほう。身軽な旅か。心が一番の荷物じゃな。", "i1_05"),
  say("i1_05", 1, "kame", "では風乗りを見せてみい。光る帯の真ん中で、羽ばたくんじゃ。", "i1_g"),
  {
    kind: "game", id: "i1_g", island: 1, game: "timing1",
    title: "風乗りチャレンジ",
    howto: "動く印が光る帯の中に来たら「はばたく」を押そう。3回中2回成功で羽根が手に入る。",
    successNext: "i1_s1", failNext: "i1_f1",
  },
  say("i1_s1", 1, "nar", "風に乗った！ 木のてっぺんに、虹の羽根が光っている。", "i1_s2"),
  say("i1_s2", 1, "sora", "やった、1枚目！ ぼくにも飛べるんだ。", "i1_c2"),
  say("i1_f1", 1, "kame", "あちゃー。羽根は風に流れて、海の向こうじゃ。", "i1_f2"),
  say("i1_f2", 1, "sora", "しょんぼり…。でも、旅はまだ始まったばかりだ。", "i1_c2"),
  choice("i1_c2", 1, "出発の前に", [
    { label: "カメじいに礼を言う", next: "i1_b1", effects: { flags: ["thanks"] } },
    { label: "巣を振り返る", next: "i1_b2" },
    { label: "すぐ飛び立つ", next: "i1_b3" },
  ]),
  say("i1_b1", 1, "kame", "礼儀正しいのう。きっと良い旅になる。行ってらっしゃい。", "i1_end"),
  say("i1_b2", 1, "sora", "帰ってくるまで、待っててね。虹を連れて帰るから。", "i1_end"),
  say("i1_b3", 1, "sora", "よーし、次の島へ一直線だ！", "i1_end"),
  say("i1_end", 1, "nar", "ソラは海を越えて飛んだ。次の島は、星が降る島。", "map2"),
  { kind: "map", id: "map2", island: 2, next: "i2_01" },
);

// ---------- 2島目 ほしふる島（ミミ） ----------
add(
  say("i2_01", 2, "nar", "夜の島。空から星が降るように、きらきら光っている。", "i2_02"),
  say("i2_02", 2, "mimi", "わあ、青い鳥！ 本物だ！ ねえねえ、どこから来たの？", "i2_03"),
  say("i2_03", 2, "sora", "はじまりの島から。虹の羽根を探してるんだ。光るもの、見なかった？", "i2_04"),
  say("i2_04", 2, "mimi", "うん！ あの星の並びの向こうにあるよ。でも、光る順番を覚えないと開かないの。", "i2_c1"),
  choice("i2_c1", 2, "ミミと少し話そう", [
    { label: "星に名前をつける", sub: "あの星は「ソラ星」", next: "i2_a1", effects: { affection: { mimi: 3 }, flags: ["star_named"] } },
    { label: "一緒に星を見る", next: "i2_a2", effects: { affection: { mimi: 2 } } },
    { label: "早く課題を始めたい", next: "i2_a3" },
  ]),
  say("i2_a1", 2, "mimi", "ソラ星！ いい名前！ ミミの星もつけて、ねえつけて！", "i2_05"),
  say("i2_a2", 2, "mimi", "きれいだねえ。誰かと見ると、もっときれい。", "i2_05"),
  say("i2_a3", 2, "mimi", "…うん、そうだね。急いでるんだもんね。", "i2_05"),
  say("i2_05", 2, "mimi", "じゃあいくよ。光る星の順番、よく覚えてね。", "i2_g"),
  {
    kind: "game", id: "i2_g", island: 2, game: "memory",
    title: "星の順番をおぼえよう",
    howto: "星が光る順番を覚えて、同じ順番に押そう。間違えは1回まで許される。",
    successNext: "i2_s1", failNext: "i2_f1",
    successEffects: { affection: { mimi: 1 } },
  },
  say("i2_s1", 2, "nar", "星の扉が開いて、虹の羽根が舞い降りた。", "i2_s2"),
  say("i2_s2", 2, "mimi", "すごいすごい！ ソラ、記憶力がいいんだね！", "i2_c2"),
  say("i2_f1", 2, "mimi", "あーあ、星が散っちゃった。羽根は…あっちの海へ。", "i2_f2"),
  say("i2_f2", 2, "sora", "ごめん、ミミ。でも星はきれいだった。", "i2_c2"),
  choice("i2_c2", 2, "ミミが、ついてきたそうにしている", [
    { label: "一緒に旅をしよう", next: "i2_b1", effects: { join: "mimi", affection: { mimi: 2 } } },
    { label: "星の約束をして、一緒に行く", sub: "全部終わったら、また星を見よう", next: "i2_b2", effects: { join: "mimi", affection: { mimi: 3 }, flags: ["star_promise"] } },
    { label: "ひとりで行く", next: "i2_b3", effects: { flags: ["alone_mimi"] } },
  ]),
  say("i2_b1", 2, "mimi", "やった！ ミミ、荷物持ちでも何でもするよ！", "i2_end"),
  say("i2_b2", 2, "mimi", "約束だよ！ 指切り…じゃなくて、耳切り！", "i2_end"),
  say("i2_b3", 2, "mimi", "そっか…。気をつけてね、ソラ。", "i2_end"),
  say("i2_end", 2, "mimi", "次の島は、本の島だよ。物知りの博士がいるの。", "i2_end2", { companion: "mimi" }),
  say("i2_end2", 2, "nar", "ソラは夜空を飛んだ。次の島は、本の島。", "map3"),
  { kind: "map", id: "map3", island: 3, next: "i3_01" },
);

// ---------- 3島目 としょかん島（ホー博士） ----------
add(
  say("i3_01", 3, "nar", "本を積み上げた塔の島。紙とインクの匂いがする。", "i3_02"),
  say("i3_02", 3, "ho", "ふむ、青い鳥。虹の羽根なら、この塔のてっぺんじゃ。", "i3_03"),
  say("i3_03", 3, "ho", "だが困ったことがあってのう。大切な本が破られた。犯人を見つけてくれんか。", "i3_c1"),
  choice("i3_c1", 3, "まず、どうする？", [
    { label: "本の修理を手伝う", next: "i3_a1", effects: { affection: { ho: 3 }, items: ["map"] } },
    { label: "島々のことを聞く", next: "i3_a2", effects: { affection: { ho: 2 }, flags: ["wisdom"] } },
    { label: "急いで推理を始める", next: "i3_a3" },
  ]),
  say("i3_a1", 3, "ho", "丁寧な仕事じゃ。お礼に、古い地図をやろう。島の秘密が描いてある。", "i3_04"),
  say("i3_a2", 3, "ho", "さいごの島には、グレイというカラスがおる。うまく飛べん、寂しい奴じゃ。", "i3_04"),
  say("i3_a3", 3, "ho", "せっかちじゃのう。まあよい、証言を聞いてくれ。", "i3_04"),
  say("i3_04", 3, "ho", "容疑者は3人。嘘をついているのは1人だけじゃ。", "i3_g"),
  {
    kind: "game", id: "i3_g", island: 3, game: "deduction",
    title: "うそつきは誰だ",
    howto: "3人の証言をよく読んで、嘘をついている1人を当てよう。全3問、2問正解で成功。",
    successNext: "i3_s1", failNext: "i3_f1",
    successEffects: { affection: { ho: 1 } },
  },
  say("i3_s1", 3, "ho", "見事じゃ！ 犯人は白状した。約束通り、羽根を渡そう。", "i3_c2"),
  say("i3_f1", 3, "ho", "うむ、推理は外れたが、犯人は自首した。…羽根は嵐の名残で飛んでしまったがの。", "i3_c2"),
  choice("i3_c2", 3, "ホー博士が、旅に興味を示している", [
    { label: "一緒に旅をしよう", next: "i3_b1", effects: { join: "ho", affection: { ho: 2 } } },
    { label: "知恵の本を借りて、一緒に行く", next: "i3_b2", effects: { join: "ho", affection: { ho: 3 }, items: ["book"] } },
    { label: "ひとりで行く", next: "i3_b3", effects: { flags: ["alone_ho"] } },
  ]),
  say("i3_b1", 3, "ho", "久しぶりの旅じゃ。足手まといにはならんぞ。", "i3_end"),
  say("i3_b2", 3, "ho", "その本は、なぞなぞの答えまで載っておる。大事にしなさい。", "i3_end"),
  say("i3_b3", 3, "ho", "そうか。知識は翼になる。覚えておきなさい。", "i3_end"),
  say("i3_end", 3, "nar", "次の島からは、太鼓の音が聞こえてくる。", "map4"),
  { kind: "map", id: "map4", island: 4, next: "i4_01" },
);

// ---------- 4島目 まつり島（ポン） ----------
add(
  say("i4_01", 4, "nar", "提灯の明かりと太鼓の音。一年中お祭りの島だ。", "i4_02"),
  say("i4_02", 4, "pon", "へいらっしゃい！ 青い鳥さん、祭りは初めてかい？", "i4_03"),
  say("i4_03", 4, "sora", "虹の羽根を探してるんだ。光る羽根、見なかった？", "i4_04"),
  say("i4_04", 4, "pon", "ああ、あれは屋台の景品さ。なぞなぞに答えたら、進呈するよ。", "i4_c1"),
  choice("i4_c1", 4, "ポンと少し話そう", [
    { label: "木の実をあげる", sub: "カメじいにもらった木の実", next: "i4_a1", cond: { item: "nuts" }, effects: { affection: { pon: 4 }, flags: ["nuts_given"] } },
    { label: "一緒に踊る", next: "i4_a2", effects: { affection: { pon: 2 } } },
    { label: "たからの話を聞く", next: "i4_a3", effects: { affection: { pon: 2 }, flags: ["treasure_talk"] } },
  ]),
  say("i4_a1", 4, "pon", "う、うまい！ こんな木の実、初めてだ。あんた、いい奴だねえ！", "i4_05"),
  say("i4_a2", 4, "pon", "ははは、鳥の踊りは初めて見たよ。最高だ！", "i4_05"),
  say("i4_a3", 4, "pon", "かがみの島にはね、金の羽根って伝説のたからがあるらしいよ。", "i4_05"),
  say("i4_05", 4, "pon", "さあ、なぞなぞの時間だ。全3問、2問正解で羽根をあげるよ。", "i4_g"),
  {
    kind: "game", id: "i4_g", island: 4, game: "quiz",
    title: "ポンのなぞなぞ屋台",
    howto: "なぞなぞに答えよう。全3問、2問正解で成功。知恵の本を持っていれば、ヒントが見られる。",
    successNext: "i4_s1", failNext: "i4_f1",
    successEffects: { affection: { pon: 1 } },
  },
  say("i4_s1", 4, "pon", "お見事！ 約束の虹の羽根だ。持っていきな。", "i4_c2"),
  say("i4_f1", 4, "pon", "残念！ 羽根は…あれ、風で飛んでっちゃった。すまないねえ。", "i4_c2"),
  choice("i4_c2", 4, "ポンが、屋台を片付け始めた", [
    { label: "一緒に旅をしよう", next: "i4_b1", effects: { join: "pon", affection: { pon: 2 } } },
    { label: "屋台を手伝ってから、一緒に行く", next: "i4_b2", effects: { join: "pon", affection: { pon: 3 } } },
    { label: "ひとりで行く", next: "i4_b3", effects: { flags: ["alone_pon"] } },
  ]),
  say("i4_b1", 4, "pon", "よし、たからさがしの旅だ。ついていくよ！", "i4_end"),
  say("i4_b2", 4, "pon", "手伝ってくれてありがとう。あんたとは、いい相棒になれそうだ。", "i4_end"),
  say("i4_b3", 4, "pon", "そっか。祭りはいつでもやってるから、また来なよ。", "i4_end"),
  say("i4_end", 4, "nar", "太鼓の音に見送られて、次の島へ。風が強くなってきた。", "map5"),
  { kind: "map", id: "map5", island: 5, next: "i5_01" },
);

// ---------- 5島目 かぜの島（ツバキ） ----------
add(
  say("i5_01", 5, "nar", "風車が勢いよく回る島。風がとても強い。", "i5_02"),
  say("i5_02", 5, "tsubaki", "大変！ 荷物の木の実が、風で飛ばされて落ちてくる！", "i5_03"),
  say("i5_03", 5, "sora", "受け止めるよ！ かごを貸して！", "i5_03b"),
  say("i5_03b", 5, "nar", "ソラは風の笛を吹いた。風が少し、やわらかくなった。", "i5_g", { item: "fue" }),
  {
    kind: "game", id: "i5_g", island: 5, game: "catch",
    title: "木の実キャッチ",
    howto: "左右に動いて、落ちてくる木の実を受け止めよう。時間内に決められた数を受け止めたら成功。",
    successNext: "i5_s1", failNext: "i5_f1",
    successEffects: { items: ["letter"] },
    failEffects: { items: ["letter"] },
  },
  say("i5_s1", 5, "tsubaki", "助かった！ お礼に、屋根に引っかかっていた虹の羽根をどうぞ。", "i5_s2"),
  say("i5_s2", 5, "tsubaki", "それと…この手紙、さいごの島のグレイさん宛てで、届けられなくて。お願いできる？", "i5_c1"),
  say("i5_f1", 5, "tsubaki", "あーあ、木の実は海の底。羽根も風の向こうへ…。", "i5_f2"),
  say("i5_f2", 5, "tsubaki", "でも手紙だけは守れたの。グレイさん宛ての手紙、届けてくれない？", "i5_c1"),
  choice("i5_c1", 5, "夕方。少し休もう", [
    { label: "ミミと夕日を見る", next: "i5_r1", cond: { companion: "mimi" }, effects: { affection: { mimi: 2 } } },
    { label: "ホー博士と本を読む", next: "i5_r2", cond: { companion: "ho" }, effects: { affection: { ho: 2 } } },
    { label: "ポンとおやつを食べる", next: "i5_r3", cond: { companion: "pon" }, effects: { affection: { pon: 2 } } },
    { label: "ひとりで夕日を見る", next: "i5_r4", effects: { flags: ["sunset"] } },
  ]),
  say("i5_r1", 5, "mimi", "夕日も星も、どっちも好き。ソラと見る夕日は、特別だね。", "i5_end"),
  say("i5_r2", 5, "ho", "この本の続きは、旅が終わったら読もうかのう。", "i5_end"),
  say("i5_r3", 5, "pon", "へへ、旅のおやつは格別だねえ。半分こ、半分こ。", "i5_end"),
  say("i5_r4", 5, "sora", "きれいな夕日。…誰かと見たら、もっときれいだったかな。", "i5_end"),
  say("i5_end", 5, "nar", "次の島は、静かで、鏡のように光っている。", "map6"),
  { kind: "map", id: "map6", island: 6, next: "i6_01" },
);

// ---------- 6島目 かがみの島（影のソラ） ----------
add(
  say("i6_01", 6, "nar", "静かな島。大きな鏡の門が、空を映している。", "i6_02"),
  say("i6_02", 6, "kage", "やあ、ぼく。虹の羽根がほしいの？", "i6_03"),
  say("i6_03", 6, "sora", "ぼくが、もうひとり…？ 君は誰？", "i6_04"),
  say("i6_04", 6, "kage", "鏡の向こうの、ぼくさ。同じ絵をそろえたら、羽根をあげるよ。", "i6_g"),
  {
    kind: "game", id: "i6_g", island: 6, game: "pairs",
    title: "かがみの絵あわせ",
    howto: "カードを2枚めくって、同じ絵をそろえよう。全部そろえたら成功。めくる回数が少ないほど良い。",
    successNext: "i6_s1", failNext: "i6_f1",
  },
  say("i6_s1", 6, "kage", "すごいね、ぼく。約束の羽根だよ。", "i6_c1"),
  say("i6_f1", 6, "kage", "残念。羽根は鏡の中へ。でも、ぼくはずっとここにいるよ。", "i6_c1"),
  choice("i6_c1", 6, "影のソラと、どう向き合う？", [
    { label: "「ありがとう」と言う", next: "i6_a1", effects: { flags: ["shadow_ok"] } },
    { label: "影を受け入れる", sub: "怖いけど、ぼくの一部だ", next: "i6_a2", effects: { flags: ["shadow_ok", "shadow_deep"] } },
    { label: "影を振り払う", next: "i6_a3", effects: { flags: ["shadow_fight"] } },
    { label: "鏡の裏を調べる", sub: "何か光っている気がする", next: "i6_a4", cond: { minClears: 1 }, effects: { items: ["gold"], flags: ["gold_found"] } },
  ]),
  say("i6_a1", 6, "kage", "…ありがとう、か。初めて言われた。嬉しいな。", "i6_c2"),
  say("i6_a2", 6, "kage", "うん。ぼくは君で、君はぼく。ずっと一緒だよ。", "i6_c2"),
  say("i6_a3", 6, "kage", "…そっか。じゃあ、ぼくはここで待ってる。", "i6_c2"),
  say("i6_a4", 6, "nar", "鏡の裏に、金色に光る羽根が隠されていた！ 伝説の金の羽根だ。", "i6_c1b"),
  choice("i6_c1b", 6, "影のソラが、こちらを見ている", [
    { label: "「ありがとう」と言う", next: "i6_a1", effects: { flags: ["shadow_ok"] } },
    { label: "影を受け入れる", sub: "怖いけど、ぼくの一部だ", next: "i6_a2", effects: { flags: ["shadow_ok", "shadow_deep"] } },
    { label: "影を振り払う", next: "i6_a3", effects: { flags: ["shadow_fight"] } },
  ]),
  choice("i6_c2", 6, "出発前に、少し休もう", [
    { label: "ミミと鏡をのぞく", next: "i6_r1", cond: { companion: "mimi" }, effects: { affection: { mimi: 2 } } },
    { label: "ホー博士と星図を見る", next: "i6_r2", cond: { companion: "ho" }, effects: { affection: { ho: 2 } } },
    { label: "ポンとたから話をする", next: "i6_r3", cond: { companion: "pon" }, effects: { affection: { pon: 2 } } },
    { label: "ひとりで空を見る", next: "i6_r4" },
  ]),
  say("i6_r1", 6, "mimi", "鏡の中のミミも、笑ってる。ねえ、もうすぐだね。", "i6_end"),
  say("i6_r2", 6, "ho", "さいごの島は、もう目と鼻の先じゃ。心の準備はよいか。", "i6_end"),
  say("i6_r3", 6, "pon", "さいごの島には、どんなたからがあるかねえ。楽しみだ。", "i6_end"),
  say("i6_r4", 6, "sora", "あとひとつ。さいごの島で、全部が決まる。", "i6_end"),
  say("i6_end", 6, "nar", "空の色が薄くなっていく。さいごの島が、近づいてきた。", "map7"),
  { kind: "map", id: "map7", island: 7, next: "i7_01" },
);

// ---------- 7島目 さいごの島（グレイ） ----------
add(
  say("i7_01", 7, "nar", "灰色の島。空も海も、色がない。", "i7_02"),
  say("i7_02", 7, "gray", "来たな、青い鳥。虹の羽根は、返さんぞ。", "i7_03"),
  say("i7_03", 7, "sora", "どうして羽根を集めたの？ 虹がないと、みんな困るんだ。", "i7_04"),
  say("i7_04", 7, "gray", "…おれはうまく飛べない。だから虹を、自分のものにしたかった。それだけだ。", "i7_c1"),
  choice("i7_c1", 7, "グレイに、どう接する？", [
    { label: "手紙を渡す", sub: "ツバキから預かった手紙", next: "i7_a1", cond: { item: "letter" }, effects: { flags: ["letter_given"] } },
    { label: "話を聞く", next: "i7_a2", effects: { flags: ["gray_talk"] } },
    { label: "風の笛を吹く", sub: "風がやわらぐかもしれない", next: "i7_a3", cond: { item: "fue" }, effects: { flags: ["fue_song"] } },
    { label: "身構える", next: "i7_a4", effects: { flags: ["gray_fight"] } },
  ]),
  say("i7_a1", 7, "gray", "…おれ宛ての手紙？ 誰も、おれに手紙なんか…。", "i7_05"),
  say("i7_a2", 7, "gray", "話を聞く？ …物好きだな。だが、羽根はまだ返さん。", "i7_05"),
  say("i7_a3", 7, "nar", "笛の音に、荒れていた風が少し静まった。グレイが目を細める。", "i7_05"),
  say("i7_a4", 7, "gray", "ほう、やる気か。いいだろう、かかってこい。", "i7_05"),
  say("i7_05", 7, "gray", "嵐が来る。羽根を守りたければ、風を乗りこなしてみせろ！", "i7_g"),
  {
    kind: "game", id: "i7_g", island: 7, game: "timingFinal",
    title: "嵐を乗りこなせ",
    howto: "速い印が光る帯の中に来たら「はばたく」を押そう。5回中3回成功で、さいごの羽根が手に入る。",
    successNext: "i7_s1", failNext: "i7_f1",
    successEffects: { flags: ["final_win"] },
  },
  say("i7_s1", 7, "nar", "嵐を乗りこなした！ さいごの虹の羽根が、ソラの手に舞い降りた。", "i7_c2"),
  say("i7_f1", 7, "gray", "はは、嵐には勝てまい。羽根は風の向こうだ。", "i7_c2"),
  choice("i7_c2", 7, "さいごに、どうする？", [
    { label: "みんなで歌う", sub: "虹の歌を、空に響かせる", next: "ending", effects: { final: "song" } },
    { label: "グレイと話し合う", next: "ending", effects: { final: "talk" } },
    { label: "羽根を取り返す", next: "ending", effects: { final: "fight" } },
    { label: "ミミと旅を続ける", next: "ending", cond: { companion: "mimi" }, effects: { final: "companion_mimi" } },
    { label: "ホー博士と旅を続ける", next: "ending", cond: { companion: "ho" }, effects: { final: "companion_ho" } },
    { label: "ポンと旅を続ける", next: "ending", cond: { companion: "pon" }, effects: { final: "companion_pon" } },
    { label: "金の羽根をかざす", next: "ending", cond: { item: "gold" }, effects: { final: "gold" } },
    { label: "ここから逃げる", next: "ending", effects: { final: "run" } },
  ]),
  { kind: "ending", id: "ending", island: 7 },
);

// ---------- エンジン ----------
export const START_NODE = "p01";

export function emptyMeta(): Meta {
  return { clears: 0, endings: {}, visited: [], totalFeathers: 0 };
}

export function newRun(meta: Meta): RunState {
  const bonus = meta.clears > 0 ? 1 : 0;
  return {
    nodeId: START_NODE,
    flags: [],
    items: [],
    affection: { mimi: bonus, ho: bonus, pon: bonus },
    joined: [],
    feathers: 0,
    history: [],
    finalChoice: null,
    startedAt: new Date().toISOString(),
  };
}

export function condMet(cond: Cond | undefined, state: RunState, meta: Meta): boolean {
  if (!cond) return true;
  if (cond.flag && !state.flags.includes(cond.flag)) return false;
  if (cond.notFlag && state.flags.includes(cond.notFlag)) return false;
  if (cond.item && !state.items.includes(cond.item)) return false;
  if (cond.companion && !state.joined.includes(cond.companion)) return false;
  if (cond.minFeathers !== undefined && state.feathers < cond.minFeathers) return false;
  if (cond.minClears !== undefined && meta.clears < cond.minClears) return false;
  return true;
}

/** 条件を満たさない会話ノードを自動で読み飛ばす */
export function settle(state: RunState, meta: Meta): RunState {
  let s = state;
  for (let i = 0; i < 200; i++) {
    const node = NODES[s.nodeId];
    if (!node) return s;
    if (node.kind === "say" && !condMet(node.cond, s, meta)) {
      s = { ...s, nodeId: node.next };
      continue;
    }
    return s;
  }
  return s;
}

function applyEffects(state: RunState, effects?: Effects): RunState {
  if (!effects) return state;
  const flags = [...state.flags];
  for (const f of effects.flags ?? []) if (!flags.includes(f)) flags.push(f);
  const items = [...state.items];
  for (const it of effects.items ?? []) if (!items.includes(it)) items.push(it);
  const affection = { ...state.affection };
  for (const [k, v] of Object.entries(effects.affection ?? {})) {
    const key = k as CompanionId;
    affection[key] = Math.min(12, affection[key] + (v ?? 0));
  }
  const joined = [...state.joined];
  if (effects.join && !joined.includes(effects.join)) joined.push(effects.join);
  return {
    ...state,
    flags,
    items,
    affection,
    joined,
    finalChoice: effects.final ?? state.finalChoice,
  };
}

export function visibleOptions(node: Node, state: RunState, meta: Meta): Option[] {
  if (node.kind !== "choice") return [];
  return node.options.filter((o) => condMet(o.cond, state, meta));
}

export function chooseOption(state: RunState, meta: Meta, option: Option): RunState {
  const node = NODES[state.nodeId];
  const island = node ? node.island : 1;
  const next = applyEffects(
    { ...state, nodeId: option.next, history: [...state.history, { island, label: option.label }] },
    option.effects,
  );
  return settle(next, meta);
}

export function advanceSay(state: RunState, meta: Meta): RunState {
  const node = NODES[state.nodeId];
  if (!node || node.kind !== "say") return state;
  return settle({ ...state, nodeId: node.next }, meta);
}

export function advanceMap(state: RunState, meta: Meta): RunState {
  const node = NODES[state.nodeId];
  if (!node || node.kind !== "map") return state;
  return settle({ ...state, nodeId: node.next }, meta);
}

/** 既読の会話を、選択・課題・地図の手前まで早送りする */
export function skipRead(state: RunState, meta: Meta): RunState {
  let s = state;
  for (let i = 0; i < 200; i++) {
    const node = NODES[s.nodeId];
    if (!node || node.kind !== "say") return s;
    if (!meta.visited.includes(node.id)) return s;
    s = advanceSay(s, meta);
  }
  return s;
}

export function gameResult(state: RunState, meta: Meta, success: boolean): RunState {
  const node = NODES[state.nodeId];
  if (!node || node.kind !== "game") return state;
  const label = success ? `「${node.title}」に成功` : `「${node.title}」は失敗`;
  let next: RunState = {
    ...state,
    nodeId: success ? node.successNext : node.failNext,
    feathers: success ? state.feathers + 1 : state.feathers,
    history: [...state.history, { island: node.island, label }],
  };
  next = applyEffects(next, success ? node.successEffects : node.failEffects);
  return settle(next, meta);
}

export function resolveEnding(state: RunState): EndingId {
  const joinedAffection = state.joined.reduce((sum, c) => sum + state.affection[c], 0);
  switch (state.finalChoice) {
    case "song":
      if (state.joined.length === 0) return "bad_alone";
      if (
        state.feathers >= 6 &&
        state.flags.includes("shadow_ok") &&
        state.flags.includes("letter_given") &&
        state.joined.length >= 2 &&
        joinedAffection >= 10
      ) {
        return "true";
      }
      return "normal";
    case "talk":
      if (state.flags.includes("letter_given")) return "normal";
      return state.feathers >= 5 ? "normal" : "bad_gray";
    case "fight":
      return state.flags.includes("final_win") ? "normal" : "bad_gray";
    case "companion_mimi":
      return state.joined.includes("mimi") && state.affection.mimi >= 6 ? "mimi" : "normal";
    case "companion_ho":
      return state.joined.includes("ho") && state.affection.ho >= 6 ? "ho" : "normal";
    case "companion_pon":
      return state.joined.includes("pon") && state.affection.pon >= 6 ? "pon" : "normal";
    case "gold":
      return state.items.includes("gold") ? "king" : "normal";
    case "run":
      if (state.joined.length === 0) return "bad_alone";
      return state.feathers <= 3 ? "bad_gray" : "normal";
    default:
      return "normal";
  }
}

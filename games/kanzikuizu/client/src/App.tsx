import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* かんじクイズ「読めそうで、読めない。」60秒の本格漢字クイズ。
   出題形式: 読み4択（音訓の罠・似た漢字の読み）/ 意味4択 / 同音漢字選び /
   かな並べ入力（読みを思い出して組み立てる）。例文つき、間違えたら解説カード
   （読み・意味・用例・罠の理由）でタイマーを止めて学べる。
   難易度: 日常の罠 → 難読 → 四字熟語・故事。
   起伏3波（時間: 日常→ほっと一息→難読の山場→ラスト10秒 / リスク: 大胆賭け /
   驚き: 四字熟語・金の漢字）＋制限性（ヒント3回・賭けの代償）。
   第2周: 正解した漢字が「文字札」として盤面に残る（最大8枚、間違えると1枚割れる）。
   次の問題と共通の字があれば「つながり」で大胆賭けの代償が半分になり、賭ける判断が変わる。
   型紙: 紙(支配)・墨/鳥青(副)・黄(小強調/報酬のみ)・赤(不正解時のみ)・弱い墨(副次文字) / 角丸12px / 主役面と選択肢3px・補助2pxか枠なし / 影はプライマリと選択肢のみ / 文字12/14/17/22/32＋主役漢字、グラデ・薄枠・英語キッカーなし */

const GAME_MS = 60_000;
const FEVER_MS = 8_000;
const WRONG_PENALTY_MS = 2_000;
const BOLD_WRONG_PENALTY_MS = 4_000;
const BOLD_WRONG_SCORE = 100;
const HINT_MAX = 3;
const TILE_MAX = 8;

type Rank = "S" | "A" | "B" | "C" | "D";
const RANK_TABLE: { rank: Rank; min: number }[] = [
  { rank: "S", min: 3400 },
  { rank: "A", min: 2600 },
  { rank: "B", min: 1800 },
  { rank: "C", min: 1000 },
  { rank: "D", min: 0 },
];
function rankOf(score: number): Rank {
  return RANK_TABLE.find((r) => score >= r.min)?.rank ?? "D";
}
function danOf(score: number): string {
  return score >= 3400 ? "名人・看板の主"
    : score >= 2600 ? "一級・看板読み"
    : score >= 1800 ? "二級・商店街の常連"
    : score >= 1000 ? "三級・見習い卒業"
    : "見習い";
}

/* ---- 出題データ ----
   wrong は「ありそうな読み間違い」だけ（音訓の罠・似た漢字の読み・熟字訓の誤読）。
   別解が成り立つ読みは入れない。末尾を落としただけの選択肢も入れない。 */
type Word = {
  kanji: string;
  yomi: string;
  wrong: [string, string, string];
  meaning: string;
  example: string;
  trap: string;
  meaningWrong?: [string, string, string];
};
const w = (
  kanji: string, yomi: string, wrong: [string, string, string],
  meaning: string, example: string, trap: string,
  meaningWrong?: [string, string, string],
): Word => ({ kanji, yomi, wrong, meaning, example, trap, meaningWrong });

/* 日常の罠: 大人でも読み間違える日常語 */
const TIER1: Word[] = [
  w("依存", "いぞん", ["よりぞん", "えぞん", "いつぞん"], "他に頼って成り立つこと", "彼は親に依存している。", "「存続」の「そん」に引っ張られやすい。依存は「いぞん」。",
    ["自分の力だけで成り立つこと", "相手を支配すること", "一時的に借りること"]),
  w("汎用", "はんよう", ["ぼんよう", "はんゆう", "ばんよう"], "広くいろいろな用途に使えること", "汎用性の高い道具だ。", "「凡（ぼん）」に似た「汎」は「はん」。"),
  w("凡例", "はんれい", ["ぼんれい", "はんれ", "ぼんれ"], "本の冒頭にある使い方の約束", "まず凡例に目を通す。", "「凡人」はぼんじん、でも「凡例」ははんれい。"),
  w("相殺", "そうさい", ["そうさつ", "あいさい", "そうせつ"], "差し引きして帳消しにすること", "利益と損失が相殺された。", "「殺す」のさつではない。相殺はそうさい。",
    ["相手を打ち負かすこと", "互いに助け合うこと", "同時に起こること"]),
  w("遵守", "じゅんしゅ", ["そんしゅ", "じゅんしゅう", "じゅんす"], "決まりを守ること", "規則を遵守する。", "「尊ぶ」のそんに引っ張られない。"),
  w("漸く", "ようやく", ["ぜんく", "しだく", "ようや"], "やっとのことで", "漸く春が来た。", "「漸進」のぜんではない熟字訓。",
    ["少しずつ進むこと", "急いで行うこと", "何度も繰り返すこと"]),
  w("強ち", "あながち", ["つよち", "きょうち", "あなが"], "必ずしも〜とは言えないさま", "強ち間違いとは言えない。", "「強い」の読みは使わない。",
    ["力強く押し切るさま", "絶対に正しいさま", "無理に進めるさま"]),
  w("悉く", "ことごとく", ["しつく", "すべからく", "ことごと"], "全部、残らず", "計画は悉く失敗した。", "「すべからく」は別の言葉（当然〜すべき）。",
    ["当然そうすべきこと", "少しずつ進めること", "知り尽くしていること"]),
  w("専ら", "もっぱら", ["せんら", "もはら", "もっぱ"], "主にそればかり", "専ら噂話に花が咲く。", "「専門」のせんではない熟字訓。",
    ["専門家だけが行うこと", "時々行うこと", "一人で抱え込むこと"]),
  w("寧ろ", "むしろ", ["ねいろ", "むし", "むしら"], "それよりもかえって", "寧ろ逆効果だ。", "「丁寧」のねいではない。",
    ["丁寧に行うこと", "静かに進めること", "同じくらいであること"]),
  w("敢えて", "あえて", ["かんえて", "あえで", "あえ"], "わざわざ、思い切って", "敢えて言わせてもらう。", "「敢闘」のかんではない。",
    ["仕方なく行うこと", "偶然そうなること", "相手に任せること"]),
  w("出納", "すいとう", ["しゅつのう", "すいどう", "しゅっとう"], "お金の出し入れ", "出納帳をつける。", "「出る」のしゅつではない。すいとう。"),
  w("境内", "けいだい", ["きょうない", "けいない", "きょうだい"], "神社や寺の敷地", "境内を散策する。", "「境界」のきょうではない。"),
  w("添付", "てんぷ", ["てんふ", "てんぷう", "そえつけ"], "書類などに付け添えること", "ファイルを添付する。", "「付く」のふに引っ張られない。てんぷ。"),
  w("捺印", "なついん", ["ねついん", "なつえん", "おしいん"], "はんこを押すこと", "契約書に捺印する。", "「捺」はなつ。"),
  w("進捗", "しんちょく", ["しんぽ", "しんちょう", "しんちょ"], "物事の進み具合", "進捗を報告する。", "「歩」に似た「捗」はちょく。",
    ["歩いて進むこと", "予定より遅れること", "新しい企画を立てること"]),
  w("逼迫", "ひっぱく", ["ひっはく", "へっぱく", "ひっぱ"], "差し迫って余裕がないこと", "財政が逼迫している。", "「迫る」のはく。促音に注意。",
    ["相手を脅すこと", "近くに寄ること", "余裕がたっぷりあること"]),
  w("完璧", "かんぺき", ["かんべき", "かんへき", "かんぺ"], "欠点がまったくないこと", "完璧な仕上がりだ。", "「壁（へき）」に似た「璧」はぺき。"),
  w("曖昧", "あいまい", ["あいばい", "あいめい", "あいみ"], "はっきりしないこと", "曖昧な返事をした。", "「昧」はまい。",
    ["明るくはっきりしていること", "暗くて見えないこと", "愛情が深いこと"]),
  w("雰囲気", "ふんいき", ["ふいんき", "ふういき", "ふんいぎ"], "その場の空気感", "和やかな雰囲気だ。", "「ふいんき」は言い間違いの代表。"),
  w("団欒", "だんらん", ["たんらん", "だんれん", "だんら"], "家族などが和やかに集まること", "家族団欒の時間。", "「欒」はらん。",
    ["一人で静かに過ごすこと", "大勢で騒ぐこと", "丸く集まって会議すること"]),
  w("憧れ", "あこがれ", ["しょうれ", "あこかれ", "あこが"], "強く心が引かれること", "都会への憧れ。", "「憧憬」のしょうではない。"),
  w("凡人", "ぼんじん", ["はんじん", "ぼんにん", "はんにん"], "ごく普通の人", "凡人には真似できない。", "「凡例」ははんれい、「凡人」はぼんじん。"),
  w("署名", "しょめい", ["しょみょう", "ちょめい", "しょめ"], "自分の名前を書くこと", "書類に署名する。", "「署」はしょ。"),
  w("退屈", "たいくつ", ["たいくち", "だいくつ", "たいく"], "することもなく暇なこと", "退屈な午後。", "「屈」はくつ。"),
  w("我慢", "がまん", ["がばん", "かまん", "がま"], "こらえること", "痛みを我慢する。", "「慢」はまん。"),
];

/* 難読: 熟字訓・当て字 */
const TIER2: Word[] = [
  w("相撲", "すもう", ["そうぼう", "そうもう", "すぼう"], "日本の国技", "相撲を取る。", "熟字訓。そうもうではない。"),
  w("土産", "みやげ", ["どみやげ", "つちさん", "みやけ"], "旅先などで買う贈り物", "土産を持って帰る。", "「土」のつちは使わない。"),
  w("今朝", "けさ", ["こんあさ", "いまあさ", "けあさ"], "今日の朝", "今朝は冷えた。", "熟字訓。"),
  w("時雨", "しぐれ", ["じぐれ", "ときあめ", "しくれ"], "晩秋から冬の通り雨", "時雨に濡れた。", "「時」のときは使わない。"),
  w("吹雪", "ふぶき", ["すいせつ", "ふふき", "ふぶぎ"], "雪が風に舞う天気", "吹雪で前が見えない。", "熟字訓。"),
  w("梅雨", "つゆ", ["ばいあめ", "うめあめ", "つよ"], "6月ごろの長雨", "梅雨に入った。", "「梅」のうめは使わない。"),
  w("七夕", "たなばた", ["ななた", "たなはた", "たなばだ"], "7月7日の星祭り", "七夕に願いを書く。", "熟字訓。"),
  w("海老", "えび", ["かいろう", "うみろう", "かいえび"], "殻のある海の生き物", "海老を焼く。", "音読みの組み合わせではない。"),
  w("胡瓜", "きゅうり", ["こか", "こうり", "きゅうに"], "緑の細長い野菜", "胡瓜を切る。", "「胡」はこ、でも読みはきゅうり。"),
  w("西瓜", "すいか", ["せいか", "さいか", "すいが"], "夏の大きな果物", "西瓜を冷やす。", "「西」のせいではない。"),
  w("葡萄", "ぶどう", ["ほどう", "ぶとう", "ぽどう"], "房になる果物", "葡萄を食べる。", "「葡」はぶ、「萄」はどう。"),
  w("蜜柑", "みかん", ["みつかん", "びっかん", "みがん"], "冬の柑橘", "蜜柑をむく。", "「蜜」のみつは使わない。"),
  w("林檎", "りんご", ["りんきん", "りんこ", "りんか"], "赤い果物", "林檎をかじる。", "「檎」はご。"),
  w("檸檬", "れもん", ["ねいもう", "れいもう", "ねもん"], "酸っぱい柑橘", "檸檬を絞る。", "当て字。"),
  w("煙草", "たばこ", ["えんくさ", "けむりくさ", "たはこ"], "吸う嗜好品", "煙草をやめた。", "当て字。"),
  w("欠伸", "あくび", ["けつしん", "かくしん", "あくぴ"], "眠いときに口が開くこと", "欠伸が出た。", "熟字訓。"),
  w("嚔", "くしゃみ", ["くじゃみ", "くしゃに", "くしゃん"], "鼻がむずむずして出る息", "嚔が止まらない。", "一字でくしゃみ。"),
  w("嘘", "うそ", ["うそう", "うぞ", "うしょ"], "本当でないこと", "嘘をつくな。", "「虚」に似た字。"),
  w("噂", "うわさ", ["うわざ", "うはさ", "うわし"], "人の口にのぼる話", "噂が広がる。", "一字でうわさ。"),
  w("真似", "まね", ["しんじ", "まに", "まめ"], "他の人のまねをすること", "真似をしないで。", "「真」のしんは使わない。"),
  w("雪崩", "なだれ", ["せつほう", "ゆきくずれ", "なだら"], "山の雪が崩れ落ちること", "雪崩に注意。", "熟字訓。"),
  w("氷柱", "つらら", ["ひょうばしら", "こおりばしら", "つらだ"], "垂れ下がった氷", "軒に氷柱が下がる。", "「柱」のはしらではない。"),
  w("団扇", "うちわ", ["だんおうぎ", "うちは", "だんわ"], "あおぐ道具", "団扇であおぐ。", "熟字訓。"),
  w("行方", "ゆくえ", ["いきかた", "いくかた", "ゆきかた"], "行った先、居場所", "行方が分からない。", "「行く」のいくではない。"),
  w("名残", "なごり", ["めいざん", "なのこり", "めいごり"], "去ったあとに残るもの", "雪の名残。", "熟字訓。"),
  w("面影", "おもかげ", ["めんえい", "おもえい", "めんかげ"], "顔つき、思い浮かぶ姿", "母の面影がある。", "「面」のめんではない。"),
  w("東雲", "しののめ", ["とううん", "ひがしくも", "しのめ"], "夜明けの空", "東雲の空が白む。", "熟字訓。"),
  w("暁", "あかつき", ["あかづき", "あかとき", "あかつぎ"], "夜明け前", "暁の空。", "一字であかつき。"),
  w("木漏れ日", "こもれび", ["きもれひ", "こもれひ", "もくろうび"], "木の間から差す日光", "木漏れ日が揺れる。", "「日」はびと濁る。"),
  w("向日葵", "ひまわり", ["こうじつき", "ひむかい", "ひまはり"], "夏の大きな花", "向日葵が咲く。", "当て字。"),
  w("紫陽花", "あじさい", ["しようか", "あじさえ", "むらさきばな"], "梅雨に咲く花", "紫陽花が色づく。", "当て字。"),
  w("蒲公英", "たんぽぽ", ["がまえい", "かまこうえい", "たんぽ"], "黄色い野の花", "蒲公英の綿毛。", "当て字。"),
];

/* 四字熟語・故事 */
const YOJI: Word[] = [
  w("一石二鳥", "いっせきにちょう", ["いちせきにちょう", "いっせきにどり", "いっせきにじょう"], "一つのことで二つの得をすること", "一石二鳥の作戦だ。", "「鳥」はちょう。",
    ["石を二つ投げること", "鳥を二羽捕まえること", "一つの失敗で二度損すること"]),
  w("十人十色", "じゅうにんといろ", ["じゅうにんじゅういろ", "とにんといろ", "じゅうにんとじき"], "人それぞれ好みや考えが違うこと", "十人十色だね。", "後半は「といろ」。",
    ["十人が同じ色を好むこと", "色の種類が多いこと", "大勢で集まること"]),
  w("七転八起", "しちてんはっき", ["しちてんはちき", "ななてんはっき", "しちころはっき"], "何度失敗しても立ち上がること", "七転八起の精神。", "「起」はき、促音に注意。",
    ["七回転んで八回起きる運動", "失敗を繰り返して諦めること", "寝起きが悪いこと"]),
  w("一期一会", "いちごいちえ", ["いっきいちえ", "いちごいっかい", "いちきいちえ"], "一生に一度の出会い", "一期一会を大切に。", "「期」はご、「会」はえ。",
    ["一度だけ会議を開くこと", "毎回同じ相手に会うこと", "時期を合わせて集まること"]),
  w("以心伝心", "いしんでんしん", ["いこころでんしん", "いしんでんじん", "いしんてんしん"], "言葉なしに心が通じ合うこと", "以心伝心だね。", "「伝」はでん。",
    ["手紙で気持ちを伝えること", "心を込めて教えること", "噂が広まること"]),
  w("臨機応変", "りんきおうへん", ["りんぎおうへん", "りんきおうべん", "りんきおへん"], "その場に応じて対応すること", "臨機応変に動く。", "「機」はき。",
    ["計画通りに進めること", "機械を上手に使うこと", "変化を避けること"]),
  w("試行錯誤", "しこうさくご", ["しぎょうさくご", "しこうさくこ", "しこうしゃくご"], "試して失敗して直す繰り返し", "試行錯誤の末に完成した。", "「行」はこう、「錯」はさく。",
    ["一度で成功すること", "間違いを隠すこと", "考えずに試すこと"]),
  w("順風満帆", "じゅんぷうまんぱん", ["じゅんふうまんぱん", "じゅんぷうばんぱん", "じゅんぷうまんぱ"], "物事が順調に進むこと", "順風満帆な航海。", "「風」はぷう、「帆」はぱんと半濁音。",
    ["風が強くて進めないこと", "帆をいっぱいに張る準備", "順番に風が吹くこと"]),
  w("臥薪嘗胆", "がしんしょうたん", ["がしんしょうだん", "ふしんしょうたん", "がしんじょうたん"], "目的のため苦労に耐えること", "臥薪嘗胆の末に雪辱した。", "故事: 薪に臥し、苦い胆を嘗めて復讐を誓った。",
    ["薪で火を起こすこと", "苦い薬を飲むこと", "寝ながら考えること"]),
  w("四面楚歌", "しめんそか", ["しめんそが", "よんめんそか", "しめんちょか"], "周りが敵ばかりで孤立すること", "四面楚歌の状況だ。", "故事: 四方から故郷・楚の歌が聞こえ、兵が散った。",
    ["四方で歌が聞こえる宴会", "歌が上手いこと", "四人で合唱すること"]),
  w("呉越同舟", "ごえつどうしゅう", ["ごえつとうしゅう", "ごえつどうふね", "ごえつどうしゅ"], "敵同士が同じ場所にいること", "呉越同舟で乗り切る。", "「舟」はしゅう。",
    ["仲の良い友と旅すること", "船で遠くへ行くこと", "国同士が同盟すること"]),
  w("朝三暮四", "ちょうさんぼし", ["あささんくれよん", "ちょうさんぼよん", "ちょうざんぼし"], "目先の違いに惑わされること", "朝三暮四に惑うな。", "故事: 猿に朝3つ暮れ4つと言い換えて納得させた。",
    ["朝と晩で態度を変えること", "三つもらって四つ返すこと", "努力を毎日続けること"]),
  w("守株待兎", "しゅしゅたいと", ["しゅじゅたいと", "しゅしゅたいう", "まもりかぶまちうさぎ"], "古い習慣に固執して進歩がないこと", "守株待兎ではいけない。", "故事: 切り株にぶつかった兎を、また来ると待ち続けた。",
    ["兎を大切に守ること", "株を買って待つこと", "忍耐強く待つ美徳"]),
  w("塞翁が馬", "さいおうがうま", ["さいおうがば", "そくおうがうま", "さいおうのうま"], "人生の吉凶は予測できないこと", "塞翁が馬というからね。", "故事: 逃げた馬が戻るなど、吉凶が入れ替わり続けた。",
    ["馬を大切に育てること", "不幸は必ず幸運に変わること", "老人が馬に乗ること"]),
  w("背水の陣", "はいすいのじん", ["せすいのじん", "はいすいのちん", "はいみずのじん"], "退路を断って戦う覚悟", "背水の陣で臨む。", "「背」ははい。",
    ["水の近くに陣を張る作戦", "逃げ道を確保すること", "背中を水で冷やすこと"]),
  w("画竜点睛", "がりょうてんせい", ["がりゅうてんせい", "がりょうてんせ", "がりょうてんしょう"], "最後の仕上げが肝心なこと", "画竜点睛を欠く。", "「竜」はりょう、「睛」はせい。",
    ["竜の絵を描くこと", "目を大きく描くこと", "最初の一筆が肝心なこと"]),
  w("竜頭蛇尾", "りゅうとうだび", ["りょうとうだび", "りゅうとうじゃび", "りゅうとうだひ"], "初めは勢いよく、終わりがしぼむこと", "竜頭蛇尾に終わった。", "「蛇」はだ。",
    ["初めは弱く終わりが強いこと", "竜と蛇が戦うこと", "頭と尻尾が逆なこと"]),
  w("虎視眈眈", "こしたんたん", ["こしたんだん", "とらしたんたん", "こしちんちん"], "機会を狙ってじっと見ること", "虎視眈眈と狙う。", "「眈」はたん。",
    ["虎のように強くあること", "遠くを眺めること", "目を閉じて待つこと"]),
  w("傍若無人", "ぼうじゃくぶじん", ["ぼうじゃくむじん", "ほうじゃくぶじん", "ぼうじゃくぶにん"], "人目を気にせず勝手に振る舞うこと", "傍若無人な態度。", "「無」はぶ。",
    ["周りに人がいないこと", "静かに振る舞うこと", "人を助けること"]),
  w("明鏡止水", "めいきょうしすい", ["めいかがみしすい", "めいきょうとすい", "めいきょうしずい"], "心が澄んで落ち着いていること", "明鏡止水の心境。", "「止」はし。",
    ["鏡を磨くこと", "水を止めること", "明るい場所で休むこと"]),
  w("一蓮托生", "いちれんたくしょう", ["いちれんたくせい", "ひとれんたくしょう", "いちれんだくしょう"], "最後まで運命を共にすること", "一蓮托生の仲だ。", "「生」はしょう。",
    ["蓮の花を育てること", "一人で生きること", "生まれ変わること"]),
  w("漁夫の利", "ぎょふのり", ["りょうふのり", "ぎょふのとし", "ぎょぶのり"], "二人が争う間に第三者が得すること", "漁夫の利を得た。", "「夫」はふ。",
    ["漁師が大漁になること", "争いに勝って得すること", "利益を分け合うこと"]),
  w("捲土重来", "けんどちょうらい", ["けんどじゅうらい", "まきつちじゅうらい", "けんとちょうらい"], "失敗のあと巻き返すこと", "捲土重来を期す。", "「重」はちょう。",
    ["土を巻き上げる嵐", "同じ失敗を繰り返すこと", "重い荷物を運ぶこと"]),
  w("切磋琢磨", "せっさたくま", ["せつさたくま", "きりさたくま", "せっさたま"], "互いに励まし合って上達すること", "切磋琢磨する仲間。", "「切」はせっ。",
    ["石を切って磨く職人技", "一人で黙々と練習すること", "競争して相手を落とすこと"]),
  w("温故知新", "おんこちしん", ["おんごちしん", "おんこちじん", "おんこじしん"], "古いことを学んで新しい知見を得ること", "温故知新の姿勢。", "「故」はこ、「知」はち。",
    ["古い物を温めること", "新しい物だけを追うこと", "昔を懐かしむこと"]),
  w("破釜沈舟", "はふちんしゅう", ["はかまちんしゅう", "はふじんしゅう", "はふちんしゅ"], "退路を断つ決死の覚悟", "破釜沈舟の覚悟。", "故事: 釜を破り舟を沈めて退路を断った。",
    ["釜と舟を修理すること", "船旅の準備をすること", "料理を失敗すること"]),
];

/* 同音漢字選び: 例文の□□に入る漢字を選ぶ */
type KanjiQ = {
  yomi: string;
  sentence: string;
  answer: string;
  wrong: [string, string, string];
  meaning: string;
  trap: string;
};
const kq = (
  yomi: string, sentence: string, answer: string,
  wrong: [string, string, string], meaning: string, trap: string,
): KanjiQ => ({ yomi, sentence, answer, wrong, meaning, trap });

const KANJI_QS: KanjiQ[] = [
  kq("いし", "彼の強い□□に感心した。", "意志", ["意思", "医師", "遺志"], "成し遂げようとする心", "意思は考え・気持ち、意志は成し遂げる心。医師は医者。"),
  kq("たいしょう", "調査の□□は学生だ。", "対象", ["対照", "対称", "対症"], "相手・的になるもの", "対照は比べること、対称は左右が釣り合う形。"),
  kq("ほしょう", "安全を□□する制度だ。", "保障", ["保証", "補償", "補章"], "権利や安全を守ること", "保証は間違いないと請け合う、補償は損害を償う。"),
  kq("しゅうしゅう", "情報を□□して分析する。", "収集", ["収拾", "終始", "修習"], "集めること", "収拾は混乱した事態を収めること。"),
  kq("かてい", "成長の□□を記録する。", "過程", ["課程", "仮定", "家庭"], "物事が進んでいく道筋", "課程は学校の教育内容、仮定は仮に決めること。"),
  kq("きかい", "絶好の□□を逃した。", "機会", ["機械", "器械", "奇会"], "ちょうどよい時", "機械・器械は道具のこと。"),
  kq("かいとう", "質問に□□する。", "回答", ["解答", "解凍", "回頭"], "問いに対して答えること", "解答は問題の答えそのもの。"),
  kq("いがい", "□□な結果になった。", "意外", ["以外", "遺骸", "異議"], "思っていたのと違うこと", "以外は「〜のほか」、異議は反対意見。"),
  kq("せいさく", "家具を□□する工場。", "製作", ["制作", "政策", "精作"], "物を作ること", "制作は芸術作品など、製作は実用品を作ること。"),
  kq("ついきゅう", "真理を□□する。", "追究", ["追求", "追及", "追給"], "どこまでも突き詰めること", "追求は利益などを追う、追及は責任を問い詰める。"),
  kq("ていじ", "資料を□□する。", "提示", ["呈示", "定時", "停止"], "示して見せること", "呈示は証拠などを差し出す法律用語。"),
  kq("ふきゅう", "スマホが急速に□□した。", "普及", ["不朽", "腐朽", "布教"], "広く行き渡ること", "不朽は永遠に残る、布教は宗教を広めること。"),
  kq("てきおう", "新しい環境に□□する。", "適応", ["適用", "適当", "適合"], "環境に合うように変わること", "適用は規則などを当てはめること。"),
  kq("かんしょう", "音楽を□□する。", "鑑賞", ["観賞", "観照", "感傷"], "芸術作品を味わうこと", "観賞は花などを眺めて楽しむこと。"),
  kq("いどう", "人事□□が発表された。", "異動", ["移動", "異同", "威動"], "職場や地位が変わること", "移動は場所が移ること。"),
  kq("けっさい", "カードで□□する。", "決済", ["決裁", "決済み", "結済"], "代金の支払いを済ませること", "決裁は上司が承認すること。"),
];

const TIERS: Word[][] = [TIER1, TIER2, YOJI];
const ALL_WORDS: Word[] = [...TIER1, ...TIER2, ...YOJI];
const NANDOKU: Word[] = [...TIER2, ...YOJI];
const NANDOKU_SET = new Set(NANDOKU.map((x) => x.kanji));
const IMI_POOL: Word[] = ALL_WORDS.filter((x) => x.meaningWrong);

/* 時間の波: 日常(0-12秒) → ほっと一息(12-28秒) → 難読の山場(28-50秒) → ラスト10秒 */
type Wave = "easy" | "relax" | "peak" | "last";
function waveOfElapsed(elapsedMs: number): Wave {
  return elapsedMs < 12_000 ? "easy" : elapsedMs < 28_000 ? "relax" : elapsedMs < 50_000 ? "peak" : "last";
}
function waveOfRemain(remainMs: number): Wave {
  return remainMs > 48_000 ? "easy" : remainMs > 32_000 ? "relax" : remainMs > 10_000 ? "peak" : "last";
}
type Format = "yomi" | "imi" | "kanji" | "kana";
const FORMAT_LABEL: Record<Format, string> = {
  yomi: "読み",
  imi: "意味",
  kanji: "漢字",
  kana: "かな並べ",
};
type QuestionKind = "normal" | "yoji" | "gold" | "daily";
type Question = {
  id: number;
  kanji: string;
  boardText: string;
  subText: string;
  answer: string;
  choices: string[];
  tiles: string[];
  format: Format;
  kind: QuestionKind;
  explainTitle: string;
  meaning: string;
  example: string;
  trap: string;
  reviewYomi: string;
};

function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

/* 読みを拍（モーラ）に分ける: 小さい「ゃゅょ」などは前の文字にくっつける */
function morae(text: string): string[] {
  const out: string[] = [];
  for (const ch of text) {
    if ("ゃゅょぁぃぅぇぉ".includes(ch) && out.length > 0) {
      out[out.length - 1] = (out[out.length - 1] as string) + ch;
    } else {
      out.push(ch);
    }
  }
  return out;
}

/* かな並べのタイル: 正解の拍＋紛らわしい拍（誤答の読みから） */
function makeTiles(word: Word): string[] {
  const answerMorae = morae(word.yomi);
  const decoyPool = shuffle(
    [...new Set(word.wrong.flatMap((x) => morae(x)))].filter((m) => !answerMorae.includes(m)),
  );
  const decoys = decoyPool.slice(0, 3);
  const filler = ["あ", "い", "う", "か", "し", "つ", "ん"];
  let fi = 0;
  while (decoys.length < 3 && fi < filler.length) {
    const f = filler[fi] as string;
    fi += 1;
    if (!answerMorae.includes(f) && !decoys.includes(f)) decoys.push(f);
  }
  return shuffle([...answerMorae, ...decoys]);
}

let questionSeq = 0;
function wordQuestion(word: Word, format: Format, kind: QuestionKind): Question {
  questionSeq += 1;
  const base = {
    id: questionSeq,
    kanji: word.kanji,
    kind,
    explainTitle: `${word.kanji}＝${word.yomi}`,
    meaning: word.meaning,
    example: word.example,
    trap: word.trap,
    reviewYomi: word.yomi,
  };
  if (format === "imi" && word.meaningWrong) {
    return {
      ...base, format,
      boardText: word.kanji,
      subText: "意味は？",
      answer: word.meaning,
      choices: shuffle([word.meaning, ...word.meaningWrong]),
      tiles: [],
    };
  }
  if (format === "kana") {
    return {
      ...base, format,
      boardText: word.kanji,
      subText: "読みを並べよう",
      answer: word.yomi,
      choices: [],
      tiles: makeTiles(word),
    };
  }
  return {
    ...base, format: "yomi",
    boardText: word.kanji,
    subText: "なんて読む？",
    answer: word.yomi,
    choices: shuffle([word.yomi, ...word.wrong]),
    tiles: [],
  };
}

function kanjiQuestion(q: KanjiQ): Question {
  questionSeq += 1;
  return {
    id: questionSeq,
    kanji: q.answer,
    boardText: q.sentence,
    subText: `「${q.yomi}」はどれ？`,
    answer: q.answer,
    choices: shuffle([q.answer, ...q.wrong]),
    tiles: [],
    format: "kanji",
    kind: "normal",
    explainTitle: `□□＝${q.answer}（${q.yomi}）`,
    meaning: q.meaning,
    example: q.sentence.replace("□□", q.answer),
    trap: q.trap,
    reviewYomi: q.yomi,
  };
}

/* ---- 今日の5問: 日付シードで全員同じ難読5問 ---- */
function todayStr(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function seededRng(seedText: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function dailyWords(dateText: string): Word[] {
  const rng = seededRng(`kanji-daily-${dateText}`);
  const pool = [...NANDOKU];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i] as Word;
    pool[i] = pool[j] as Word;
    pool[j] = tmp;
  }
  return pool.slice(0, 5);
}

/* ---- シェア用記号列（答えは伏せる） ---- */
function buildShareText(args: {
  results: boolean[]; score: number; rank: Rank; dailyCleared: number; dateText: string;
}): string {
  const tiles = args.results.map((ok) => (ok ? "🐦" : "・")).join("");
  return [
    `かんじクイズ ${args.dateText}`,
    tiles || "🐦",
    `${args.score.toLocaleString()}てん ${args.rank}・今日の5問 ${args.dailyCleared}/5`,
  ].join("\n");
}

const storage = {
  get(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* 保存できなくてもゲームは続く */ }
  },
};

function pointsFor(dtMs: number, fever: boolean): number {
  const speedBonus = Math.max(0, Math.round(100 - (dtMs / 1000) * 25));
  return (150 + speedBonus) * (fever ? 2 : 1);
}

/* リスクの波: 大胆は2倍、外すと-100点・-4秒。金の漢字3倍、四字熟語2倍、
   今日の5問1.5倍、かな並べ（思い出す形式）1.5倍、ヒント使用は半分 */
function calcPoints(
  dtMs: number, fever: boolean, bold: boolean,
  kind: QuestionKind, format: Format, hinted: boolean,
): number {
  const kindMul = kind === "gold" ? 3 : kind === "yoji" ? 2 : kind === "daily" ? 1.5 : 1;
  const formatMul = format === "kana" ? 1.5 : 1;
  const pts = Math.round(pointsFor(dtMs, fever) * (bold ? 2 : 1) * kindMul * formatMul);
  return hinted ? Math.floor(pts / 2) : pts;
}

/* ---- 文字札: 正解が盤面に残り、次の賭け判断を変える ---- */
function kanjiChars(text: string): string[] {
  return [...text].filter((ch) => /[\u4e00-\u9fff]/.test(ch));
}
function connectedChar(tiles: string[], kanji: string): string | null {
  const owned = new Set(tiles.flatMap((t) => kanjiChars(t)));
  return kanjiChars(kanji).find((ch) => owned.has(ch)) ?? null;
}
function addTile(tiles: string[], kanji: string): string[] {
  return [...tiles, kanji].slice(-TILE_MAX);
}

/* ---- 自己テスト: 全問の選択肢・タイル・解説・ランク境界をその場で検証 ---- */
function runSelfTest(): { label: string; ok: boolean }[] {
  const results: { label: string; ok: boolean }[] = [];
  let choicesOk = true;
  for (const word of ALL_WORDS) {
    for (let t = 0; t < 10; t++) {
      const q = wordQuestion(word, "yomi", "normal");
      if (
        q.choices.length !== 4 ||
        new Set(q.choices).size !== 4 ||
        q.choices.filter((c) => c === word.yomi).length !== 1
      ) choicesOk = false;
    }
  }
  results.push({ label: `全${ALL_WORDS.length}問×10回、読み4択に正解が1つだけ入る`, ok: choicesOk });
  results.push({
    label: "読みは全部ひらがな、漢字の重複なし、解説（意味・用例・罠）が全部ある",
    ok:
      ALL_WORDS.every((x) =>
        /^[ぁ-んー]+$/.test(x.yomi) &&
        x.wrong.every((y) => /^[ぁ-んー]+$/.test(y)) &&
        x.meaning.length > 0 && x.example.includes(x.kanji.replace(/が馬|の陣|の利/g, (m) => m)) &&
        x.trap.length > 0) &&
      new Set(ALL_WORDS.map((x) => x.kanji)).size === ALL_WORDS.length,
  });
  let tilesOk = true;
  for (const word of ALL_WORDS) {
    const tiles = makeTiles(word);
    const need = morae(word.yomi);
    const pool = [...tiles];
    for (const m of need) {
      const idx = pool.indexOf(m);
      if (idx < 0) tilesOk = false;
      else pool.splice(idx, 1);
    }
    if (tiles.length !== need.length + 3) tilesOk = false;
  }
  results.push({ label: "かな並べタイルに正解の拍が全部入り、紛らわしい拍が3つ混ざる", ok: tilesOk });
  results.push({
    label: `意味問題${IMI_POOL.length}問・同音漢字選び${KANJI_QS.length}問、選択肢に正解が1つだけ`,
    ok:
      IMI_POOL.length >= 20 &&
      IMI_POOL.every((x) => {
        const q = wordQuestion(x, "imi", "normal");
        return q.choices.length === 4 && new Set(q.choices).size === 4 &&
          q.choices.filter((c) => c === x.meaning).length === 1;
      }) &&
      KANJI_QS.every((x) => {
        const q = kanjiQuestion(x);
        return q.choices.length === 4 && new Set(q.choices).size === 4 &&
          q.choices.filter((c) => c === x.answer).length === 1 &&
          x.sentence.includes("□□");
      }),
  });
  results.push({
    label: "時間の波: 日常の罠→ほっと一息→難読の山場→ラスト10秒",
    ok:
      waveOfElapsed(0) === "easy" && waveOfElapsed(11_999) === "easy" &&
      waveOfElapsed(12_000) === "relax" && waveOfElapsed(28_000) === "peak" &&
      waveOfElapsed(50_000) === "last" &&
      TIERS.every((t) => t.length >= 20),
  });
  const dailyA = dailyWords("2026-12-14").map((x) => x.kanji);
  const dailyB = dailyWords("2026-12-14").map((x) => x.kanji);
  const dailyC = dailyWords("2026-12-15").map((x) => x.kanji);
  results.push({
    label: "今日の5問は日付シードで全員同じ・重複なし・難読から",
    ok:
      dailyA.length === 5 && new Set(dailyA).size === 5 &&
      dailyA.join() === dailyB.join() && dailyA.join() !== dailyC.join() &&
      dailyA.every((k) => NANDOKU_SET.has(k)),
  });
  results.push({
    label: "大胆2倍・金の漢字3倍・四字熟語2倍・かな並べ1.5倍・ヒントで半分",
    ok:
      calcPoints(500, false, true, "normal", "yomi", false) === calcPoints(500, false, false, "normal", "yomi", false) * 2 &&
      calcPoints(500, false, false, "gold", "yomi", false) === calcPoints(500, false, false, "normal", "yomi", false) * 3 &&
      calcPoints(500, false, false, "yoji", "yomi", false) === calcPoints(500, false, false, "normal", "yomi", false) * 2 &&
      calcPoints(500, false, false, "normal", "kana", false) > calcPoints(500, false, false, "normal", "yomi", false) &&
      calcPoints(500, false, false, "normal", "yomi", true) === Math.floor(calcPoints(500, false, false, "normal", "yomi", false) / 2),
  });
  const share = buildShareText({ results: [true, false, true], score: 3200, rank: "B", dailyCleared: 2, dateText: "2026-12-14" });
  results.push({
    label: "シェア記号列に答え（読み）が入らない・段位が付く",
    ok:
      share.includes("🐦・🐦") && share.includes("3,200てん") &&
      !ALL_WORDS.some((x) => share.includes(x.yomi)) &&
      danOf(3400).startsWith("名人") && danOf(0) === "見習い",
  });
  results.push({
    label: "文字札: 共通の字でつながり、最大8枚、かな・記号は数えない",
    ok:
      connectedChar(["依存", "相殺"], "相撲") === "相" &&
      connectedChar(["依存"], "汎用") === null &&
      connectedChar(["塞翁が馬"], "馬") === "馬" &&
      addTile(Array.from({ length: TILE_MAX }, (_, i) => `字${i}`), "新").length === TILE_MAX &&
      addTile(["依存"], "汎用").join() === "依存,汎用",
  });
  results.push({
    label: "ランク境界 S3400 / A2600 / B1800 / C1000",
    ok:
      rankOf(3400) === "S" && rankOf(3399) === "A" && rankOf(2600) === "A" &&
      rankOf(1800) === "B" && rankOf(1000) === "C" && rankOf(999) === "D" && rankOf(0) === "D",
  });
  results.push({
    label: "はやいほど高得点、フィーバーで2倍",
    ok: pointsFor(500, false) > pointsFor(4000, false) && pointsFor(500, true) === pointsFor(500, false) * 2,
  });
  return results;
}

/* ---- 青い鳥あおまる: 先生でなく一緒に悩む同級生。表情で反応する ---- */
type Mood = "normal" | "happy" | "sad" | "doki";
function Aomaru({ size, mood }: { size: number; mood: Mood }) {
  return (
    <svg className={`aomaru-${mood}`} width={size} height={size * 0.82} viewBox="0 0 200 164" role="img" aria-label="青い鳥あおまる">
      <path d="M46 104 L14 92 L26 118 L10 124 L42 136 Z" fill="var(--blue)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      <ellipse cx="106" cy="96" rx="56" ry="46" fill="var(--blue)" stroke="var(--ink)" strokeWidth="5" />
      <ellipse cx="126" cy="112" rx="33" ry="26" fill="var(--paper)" />
      <path className="aomaru-wing" d="M78 88 Q104 70 124 94 Q104 124 76 114 Q64 100 78 88 Z" fill="var(--blue)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      <path d="M126 56 Q116 28 136 16 Q146 38 140 58 Z" fill="var(--blue)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      <circle cx="120" cy="84" r="8" fill="var(--yellow)" opacity="0.9" />
      {mood === "happy" && (
        <path d="M128 70 Q138 58 148 70" fill="none" stroke="var(--ink)" strokeWidth="6" strokeLinecap="round" />
      )}
      {mood === "sad" && (
        <g stroke="var(--ink)" strokeWidth="6" strokeLinecap="round">
          <line x1="130" y1="60" x2="146" y2="74" />
          <line x1="146" y1="60" x2="130" y2="74" />
        </g>
      )}
      {mood === "doki" && (
        <path d="M138 56 l4 9 10 1 -7 7 2 10 -9-6 -9 6 2-10 -7-7 10-1 Z" fill="var(--yellow)" stroke="var(--ink)" strokeWidth="3" strokeLinejoin="round" />
      )}
      {mood === "normal" && (
        <>
          <circle cx="138" cy="68" r="7" fill="var(--ink)" />
          <circle cx="141" cy="65" r="2.4" fill="var(--paper)" />
        </>
      )}
      {mood === "sad" ? (
        <path d="M154 86 L188 78 L156 98 Z" fill="var(--yellow)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      ) : (
        <path d="M156 72 L190 82 L154 96 Z" fill="var(--yellow)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      )}
    </svg>
  );
}

/* ---- 遠景: あおまる商店街・書店の店構え（単色面＋墨の太線、既存6色のみ） ----
   中央は紙色のまま空けて文字を読めるようにし、屋根・のれん・本棚・提灯は
   上端と左右の縁に置いて奥行きを作る。提灯の光は単色円の重なり。 */
const SPINE_COLORS = ["var(--blue)", "var(--paper)", "var(--blue-dark)", "var(--paper)", "var(--blue)", "var(--yellow)", "var(--paper)", "var(--blue-dark)"];
function Lantern({ cx, cy, fever, flip }: { cx: number; cy: number; fever: boolean; flip?: boolean }) {
  return (
    <g>
      <circle className={fever ? "lantern-halo lantern-halo-fever" : "lantern-halo"} cx={cx} cy={cy} r={fever ? 44 : 34} fill="var(--yellow)" opacity={fever ? 0.36 : 0.12} />
      <circle className={fever ? "lantern-halo lantern-halo-fever" : "lantern-halo"} cx={cx} cy={cy} r={fever ? 32 : 25} fill="var(--yellow)" opacity={fever ? 0.44 : 0.17} />
      <g className={fever ? "lantern lantern-fever" : "lantern"} style={flip ? { animationDelay: "-1.6s" } : undefined}>
        <line x1={cx} y1={cy - 52} x2={cx} y2={cy - 24} stroke="var(--ink)" strokeWidth="4" />
        <rect x={cx - 9} y={cy - 27} width="18" height="7" fill="var(--ink)" />
        <ellipse cx={cx} cy={cy} rx="19" ry="24" fill="var(--yellow)" stroke="var(--ink)" strokeWidth="4" />
        <path d={`M${cx - 13} ${cy - 19} Q${cx - 17} ${cy} ${cx - 13} ${cy + 19}`} fill="none" stroke="var(--ink)" strokeWidth="3" />
        <path d={`M${cx + 13} ${cy - 19} Q${cx + 17} ${cy} ${cx + 13} ${cy + 19}`} fill="none" stroke="var(--ink)" strokeWidth="3" />
        <line x1={cx} y1={cy - 24} x2={cx} y2={cy + 24} stroke="var(--ink)" strokeWidth="3" />
        <rect x={cx - 9} y={cy + 20} width="18" height="7" fill="var(--ink)" />
        <line x1={cx} y1={cy + 27} x2={cx} y2={cy + 40} stroke="var(--ink)" strokeWidth="4" strokeLinecap="round" />
      </g>
    </g>
  );
}
function SideShelf({ x, flip }: { x: number; flip?: boolean }) {
  const rows = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  return (
    <g>
      <rect x={x} y="196" width="23" height="648" fill="var(--paper)" stroke="var(--ink)" strokeWidth="4" />
      {rows.map((r) => (
        <g key={r}>
          {[0, 1, 2].map((i) => (
            <rect key={i}
              x={x + 2.5 + i * 6.5} y={204 + r * 72 + ((r + i) % 3) * 3}
              width="5" height={52 - ((r + i) % 3) * 3}
              fill={SPINE_COLORS[(r * 3 + i + (flip ? 4 : 0)) % SPINE_COLORS.length]}
              stroke="var(--ink)" strokeWidth="2.5" />
          ))}
          <line x1={x} y1={262 + r * 72} x2={x + 23} y2={262 + r * 72} stroke="var(--ink)" strokeWidth="4" />
        </g>
      ))}
    </g>
  );
}
function StreetBackdrop({ fever }: { fever: boolean }) {
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" style={{ opacity: fever ? 0.5 : 0.3 }} viewBox="0 0 390 844"
      preserveAspectRatio="xMidYMin slice" aria-hidden="true">
      <defs>
        <pattern id="paper-dots" width="26" height="26" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="1.6" fill="var(--ink)" opacity="0.04" />
        </pattern>
      </defs>
      <rect x="0" y="0" width="390" height="844" fill="var(--paper)" />
      <rect x="0" y="0" width="390" height="844" fill="url(#paper-dots)" />
      {/* 遠くの店並み（左右の奥） */}
      <rect x="-6" y="118" width="36" height="726" fill="var(--blue)" opacity="0.28" />
      <rect x="360" y="118" width="36" height="726" fill="var(--blue)" opacity="0.28" />
      <path d="M-6 118 L12 96 L30 118 Z" fill="var(--blue-dark)" opacity="0.45" />
      <path d="M360 118 L378 96 L396 118 Z" fill="var(--blue-dark)" opacity="0.45" />
      {/* 左右の本棚 */}
      <SideShelf x={0} />
      <SideShelf x={367} flip />
      {/* 屋根 */}
      <path d="M-8 44 L48 8 L342 8 L398 44 L398 58 L-8 58 Z" fill="var(--blue-dark)" stroke="var(--ink)" strokeWidth="4" strokeLinejoin="round" />
      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => (
        <path key={i} d={`M${6 + i * 33} 52 Q${22 + i * 33} 34 ${38 + i * 33} 52`} fill="none" stroke="var(--paper)" strokeWidth="3.5" />
      ))}
      <rect x="150" y="0" width="90" height="12" fill="var(--yellow)" stroke="var(--ink)" strokeWidth="3.5" />
      {/* のれん（左右） */}
      {[0, 342].map((x) => (
        <g key={x} className="noren" style={x > 0 ? { animationDelay: "-2s" } : undefined}>
          <rect x={x} y="58" width="48" height="78" fill="var(--blue-dark)" stroke="var(--ink)" strokeWidth="4" />
          <line x1={x + 16} y1="58" x2={x + 16} y2="136" stroke="var(--ink)" strokeWidth="3.5" />
          <line x1={x + 32} y1="58" x2={x + 32} y2="136" stroke="var(--ink)" strokeWidth="3.5" />
          <circle cx={x + 24} cy="94" r="11" fill="none" stroke="var(--paper)" strokeWidth="4" />
        </g>
      ))}
      {/* 提灯 */}
      <Lantern cx={24} cy={182} fever={fever} />
      <Lantern cx={366} cy={182} fever={fever} flip />
    </svg>
  );
}

/* 近景・下端: 本の背表紙列 */
function BookSpineRow() {
  const heights = [9, 11, 8, 10, 9, 11, 8, 10, 11, 8, 10, 9, 11, 9, 8, 11, 10, 8, 10, 9, 11, 9, 10, 8];
  return (
    <div className="pointer-events-none relative z-10 flex flex-none items-end gap-[3px] overflow-hidden px-1"
      style={{ height: 13, borderTop: "2px solid var(--ink)", background: "var(--paper)", opacity: 0.4 }} aria-hidden="true">
      {heights.map((h, i) => (
        <span key={i} className="flex-none" style={{
          width: i % 4 === 2 ? 22 : 15, height: h,
          background: SPINE_COLORS[i % SPINE_COLORS.length],
          border: "2.5px solid var(--ink)", borderBottom: "none", borderRadius: "4px 4px 0 0",
        }} />
      ))}
    </div>
  );
}

/* 紙の吹き出し */
function SpeechBubble({ children }: { children: React.ReactNode }) {
  return (
    <span className="relative inline-block" style={{
      background: "var(--paper)", border: "2.5px solid var(--ink)", borderRadius: 12,
      boxShadow: "0 2px 0 var(--ink)", padding: "3px 10px",
      fontSize: 13, fontWeight: 700, lineHeight: 1.35,
    }}>
      {children}
      <span aria-hidden="true" className="absolute" style={{
        right: 18, bottom: -8, width: 12, height: 12, background: "var(--paper)",
        borderRight: "2.5px solid var(--ink)", borderBottom: "2.5px solid var(--ink)",
        transform: "rotate(45deg)",
      }} />
    </span>
  );
}

/* 成功演出: 紙片が舞う */
const CONFETTI = [
  { dx: -96, dy: -64, rot: 240, c: "var(--blue)", w: 10, h: 6 },
  { dx: -64, dy: -92, rot: -200, c: "var(--yellow)", w: 8, h: 8 },
  { dx: -30, dy: -104, rot: 320, c: "var(--blue-dark)", w: 10, h: 6 },
  { dx: 8, dy: -112, rot: -280, c: "var(--yellow)", w: 9, h: 9 },
  { dx: 44, dy: -98, rot: 200, c: "var(--blue)", w: 10, h: 6 },
  { dx: 82, dy: -78, rot: -320, c: "var(--paper)", w: 9, h: 7 },
  { dx: 108, dy: -40, rot: 260, c: "var(--blue)", w: 10, h: 6 },
  { dx: -112, dy: -28, rot: -240, c: "var(--blue-dark)", w: 9, h: 7 },
  { dx: -52, dy: -44, rot: 180, c: "var(--paper)", w: 8, h: 8 },
  { dx: 62, dy: -52, rot: -180, c: "var(--blue)", w: 8, h: 8 },
  { dx: -16, dy: -70, rot: 300, c: "var(--paper)", w: 10, h: 6 },
  { dx: 26, dy: -34, rot: -260, c: "var(--blue-dark)", w: 9, h: 7 },
];
function PaperConfetti() {
  return (
    <span className="pointer-events-none absolute" aria-hidden="true"
      style={{ left: "50%", top: "58%", zIndex: 20 }}>
      {CONFETTI.map((p, i) => (
        <span key={i} className="confetti-piece absolute" style={{
          width: p.w, height: p.h, background: p.c,
          border: "2px solid var(--ink)", borderRadius: i % 3 === 0 ? "50%" : 2,
          ["--dx" as string]: `${p.dx}px`, ["--dy" as string]: `${p.dy}px`,
          ["--rot" as string]: `${p.rot}deg`, animationDelay: `${i * 0.03}s`,
        } as React.CSSProperties} />
      ))}
    </span>
  );
}

/* 筆描き風の○と× */
function BrushMaru() {
  return (
    <svg className="pointer-events-none absolute" aria-hidden="true" width="62" height="62"
      viewBox="0 0 62 62" style={{ left: 10, top: 6, zIndex: 3 }}>
      <path className="brush-maru" d="M34 6 C52 8 58 24 54 38 C50 53 34 59 21 54 C7 49 3 33 9 20 C15 7 30 3 42 9"
        fill="none" stroke="var(--blue-dark)" strokeWidth="6.5" strokeLinecap="round" />
      <path className="brush-maru" d="M34 10 C48 12 54 25 51 37"
        fill="none" stroke="var(--blue)" strokeWidth="3" strokeLinecap="round" opacity="0.65" />
    </svg>
  );
}
function BrushCross() {
  return (
    <svg className="pointer-events-none absolute" aria-hidden="true" width="52" height="52"
      viewBox="0 0 52 52" style={{ left: 14, top: 8, zIndex: 3 }}>
      <path className="brush-cross" d="M10 8 L42 44" fill="none" stroke="var(--coral)" strokeWidth="7" strokeLinecap="round" />
      <path className="brush-cross" d="M42 10 L12 44" fill="none" stroke="var(--coral)" strokeWidth="7" strokeLinecap="round"
        style={{ animationDelay: "0.16s" }} />
    </svg>
  );
}

/* ---- 木の看板（漢字看板） ---- */
function Board({
  children, mood, shakeKey, birdSize, height, fever = false, celebrate = false,
}: {
  children: React.ReactNode; mood: Mood; shakeKey: number; birdSize: number; height: number | string;
  fever?: boolean; celebrate?: boolean;
}) {
  const birdClass = mood === "happy" ? "bird-jump" : mood === "sad" ? "bird-droop" : "bird-idle";
  return (
    <div className="relative w-full" style={{ height }}>
      {/* 吊り紐 */}
      <svg className="pointer-events-none absolute w-full" aria-hidden="true"
        style={{ left: 0, top: -30, height: 34, zIndex: 0 }} viewBox="0 0 390 34" preserveAspectRatio="none">
        <line x1="52" y1="0" x2="30" y2="34" stroke="var(--ink)" strokeWidth="3.5" />
        <line x1="338" y1="0" x2="360" y2="34" stroke="var(--ink)" strokeWidth="3.5" />
        <circle cx="52" cy="3" r="4" fill="var(--ink)" />
        <circle cx="338" cy="3" r="4" fill="var(--ink)" />
      </svg>
      <div
        key={`shake-${shakeKey}`}
        className={`${shakeKey > 0 ? "board-shake" : "board-hang"} relative h-full w-full`}
        style={{
          background: "var(--blue-dark)",
          border: "3px solid var(--ink)",
          borderRadius: 12,
          color: "var(--ink)",
          boxShadow: fever
            ? "0 4px 0 var(--ink), 0 0 0 3px var(--yellow)"
            : "0 4px 0 var(--ink)",
          padding: 6,
        }}
      >
        {/* 木目 */}
        <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true"
          viewBox="0 0 390 220" preserveAspectRatio="none">
          <path d="M6 7 Q100 3 200 7 T384 6" fill="none" stroke="var(--paper)" strokeWidth="2.5" opacity="0.14" />
          <path d="M6 213 Q110 217 210 213 T384 214" fill="none" stroke="var(--paper)" strokeWidth="2.5" opacity="0.14" />
          <path d="M7 30 Q4 110 7 190" fill="none" stroke="var(--paper)" strokeWidth="2.5" opacity="0.14" />
          <path d="M383 30 Q386 110 383 190" fill="none" stroke="var(--paper)" strokeWidth="2.5" opacity="0.14" />
          <circle cx="16" cy="16" r="3.5" fill="var(--paper)" />
          <circle cx="374" cy="16" r="3.5" fill="var(--paper)" />
          <circle cx="16" cy="204" r="3.5" fill="var(--paper)" />
          <circle cx="374" cy="204" r="3.5" fill="var(--paper)" />
        </svg>
        <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-3"
          style={{ background: "var(--paper)", border: "3px solid var(--ink)", borderRadius: 12 }}>
          <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true"
            viewBox="0 0 320 300" preserveAspectRatio="xMidYMid slice">
            <circle cx="160" cy="128" r="104" fill="var(--blue)" opacity="0.06" />
            <circle cx="160" cy="128" r="76" fill="var(--yellow)" opacity="0.08" />
          </svg>
          {celebrate && <PaperConfetti />}
          <div className="relative z-10 flex flex-col items-center">{children}</div>
        </div>
      </div>
      {/* あおまる＋足元影 */}
      <div className="pointer-events-none absolute" style={{ right: -4, bottom: -16, zIndex: 4 }} aria-hidden="true">
        <div className={birdClass}>
          <Aomaru size={birdSize} mood={mood} />
        </div>
        <div className={mood === "normal" || mood === "doki" ? "bird-shadow mx-auto" : "mx-auto"}
          style={{
            width: birdSize * 0.62, height: 9, borderRadius: "50%",
            background: "var(--ink)", opacity: mood === "happy" ? 0.14 : 0.26, marginTop: -4,
          }} />
      </div>
    </div>
  );
}

/* 操作は絵で3手順: 漢字を見る → 読みを選ぶ → 解説を読む */
function HowToSteps() {
  const steps = [
    { n: "1", label: "漢字を見る", pic: <span style={{ fontSize: 32, fontWeight: 900, lineHeight: 1.15 }}>汎用</span> },
    {
      n: "2", label: "読みを選ぶ",
      pic: (
        <span style={{
          display: "inline-block", fontSize: 15, fontWeight: 800, lineHeight: 1.3, whiteSpace: "nowrap",
          background: "var(--blue-dark)", color: "var(--paper)",
          border: "3px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)",
          padding: "6px 4px",
        }}>はんよう</span>
      ),
    },
    {
      n: "3", label: "解説を読む",
      pic: (
        <span style={{ fontSize: 19, fontWeight: 900, lineHeight: 1.35 }}>
          <span style={{ color: "var(--blue-dark)" }}>○ 正解</span>
          <span style={{ color: "var(--coral)" }}> ×</span>
        </span>
      ),
    },
  ];
  return (
    <div className="-mx-2 mt-4 flex items-stretch justify-center gap-1" role="list"
      aria-label="遊び方 3手順: 1 漢字を見る、2 読みを選ぶ、3 解説を読む">
      {steps.map((s, i) => (
        <div key={s.n} className="flex items-center gap-1">
          <div role="listitem" className="text-center" style={{
            background: "var(--paper)", border: "2.5px solid var(--ink)", borderRadius: 12,
            boxShadow: "0 2px 0 var(--ink)", padding: "6px 6px 4px", minWidth: 84,
          }}>
            
            <div style={{ height: 44, display: "flex", alignItems: "center", justifyContent: "center" }}>{s.pic}</div>
            <div style={{ fontSize: 14, fontWeight: 800, lineHeight: 1.4 }}>{s.label}</div>
          </div>
          {i < steps.length - 1 && (
            <span aria-hidden="true" style={{ fontSize: 22, fontWeight: 900, color: "var(--blue-dark)" }}>→</span>
          )}
        </div>
      ))}
    </div>
  );
}

type Phase = "title" | "count" | "play" | "result";
type Explanation = { picked: string; question: Question; penaltyLabel: string };

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const submit = useMutation({
    mutationFn: (r: { score: number; correct: number; total: number; maxCombo: number; rank: Rank }) =>
      api.submitResult(r),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["best"] }),
    onError: () => {},
  });

  const [phase, setPhase] = useState<Phase>("title");
  const [count, setCount] = useState(3);
  const [question, setQuestion] = useState<Question>(() => wordQuestion(TIER1[0] as Word, "yomi", "normal"));
  const [remainMs, setRemainMs] = useState(GAME_MS);
  const [score, setScore] = useState(0);
  const [correct, setCorrect] = useState(0);
  const [total, setTotal] = useState(0);
  const [combo, setCombo] = useState(0);
  const [maxCombo, setMaxCombo] = useState(0);
  const [feverLeftMs, setFeverLeftMs] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [popup, setPopup] = useState<{ key: number; text: string; good: boolean } | null>(null);
  const [shakeKey, setShakeKey] = useState(0);
  const [isNewBest, setIsNewBest] = useState(false);
  const [soundOn, setSoundOn] = useState(() => storage.get("kanji-sound") !== "off");
  const [testResult, setTestResult] = useState<{ label: string; ok: boolean }[] | null>(null);
  const [shownScore, setShownScore] = useState(0);
  const [missed, setMissed] = useState<{ kanji: string; yomi: string; meaning: string }[]>([]);
  const [paused, setPaused] = useState(false);
  const [bold, setBold] = useState(false);
  const [hintsLeft, setHintsLeft] = useState(HINT_MAX);
  const [eliminated, setEliminated] = useState<string | null>(null);
  const [hintedThisQ, setHintedThisQ] = useState(false);
  const [hintFirst, setHintFirst] = useState<string | null>(null);
  const [explanation, setExplanation] = useState<Explanation | null>(null);
  const [kanaPicked, setKanaPicked] = useState<number[]>([]);
  const [speech, setSpeech] = useState("まるっと、いこう！");
  const [allResults, setAllResults] = useState<boolean[]>([]);
  const [copied, setCopied] = useState(false);
  const [showZukan, setShowZukan] = useState(false);
  const [newZukan, setNewZukan] = useState<string[]>([]);
  const [tiles, setTiles] = useState<string[]>([]);
  const dateText = todayStr();
  const today5 = useMemo(() => dailyWords(dateText), [dateText]);
  const [dailyCleared, setDailyCleared] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(storage.get(`kanji-daily-${todayStr()}`) ?? "[]") as unknown;
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  });
  const [zukan, setZukan] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(storage.get("kanji-zukan") ?? "[]") as unknown;
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  });

  const elapsedRef = useRef(0);
  const penaltyRef = useRef(0);
  const feverLeftRef = useRef(0);
  const lastTickRef = useRef(0);
  const questionAtRef = useRef(0);
  const lockedRef = useRef(false);
  const submittedRef = useRef(false);
  const decksRef = useRef<Word[][]>(TIERS.map((t) => shuffle(t)));
  const deckPosRef = useRef<number[]>([0, 0, 0]);
  const kanjiDeckRef = useRef<KanjiQ[]>(shuffle(KANJI_QS));
  const kanjiPosRef = useRef(0);
  const imiDeckRef = useRef<Word[]>(shuffle(IMI_POOL));
  const imiPosRef = useRef(0);
  const dailyQueueRef = useRef<Word[]>([]);
  const dailyCountRef = useRef(0);
  const prevWaveRef = useRef<Wave>("easy");
  const boldRef = useRef(false);
  const tilesRef = useRef<string[]>([]);
  const hintedRef = useRef(false);
  const explanationRef = useRef(false);
  const explanationAtRef = useRef(0);
  const stateRef = useRef({ score: 0, correct: 0, total: 0, maxCombo: 0 });
  const audioRef = useRef<AudioContext | null>(null);
  const runIdRef = useRef(0);
  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const advanceCallbackRef = useRef<(() => void) | null>(null);
  const pendingAdvanceRef = useRef<(() => void) | null>(null);
  const pausedRef = useRef(false);
  const pausedAtRef = useRef(0);
  const phaseChangedAtRef = useRef(performance.now());
  const lastResultRef = useRef<{
    score: number; correct: number; total: number; maxCombo: number; rank: Rank;
  } | null>(null);

  const fever = feverLeftMs > 0;
  const localBest = useMemo(() => {
    const v = Number(storage.get("kanji-best2") ?? 0);
    return Number.isFinite(v) ? v : 0;
  }, [phase]);
  const bestScore = Math.max(bestQuery.data?.best?.score ?? 0, localBest);
  const bestRank = bestScore > 0 ? rankOf(bestScore) : null;

  const beep = useCallback((freqs: number[], dur = 0.09) => {
    if (!soundOn) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      freqs.forEach((f, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.16, ctx.currentTime + i * dur);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (i + 1) * dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + i * dur);
        osc.stop(ctx.currentTime + (i + 1) * dur);
      });
    } catch { /* 音が出なくてもゲームは続く */ }
  }, [soundOn]);

  const drawFromTier = useCallback((tier: number, prevKanji: string | null): Word => {
    let deck = decksRef.current[tier] ?? [];
    let pos = deckPosRef.current[tier] ?? 0;
    if (pos >= deck.length) {
      deck = shuffle(TIERS[tier] as Word[]);
      decksRef.current[tier] = deck;
      pos = 0;
    }
    let word = deck[pos] as Word;
    pos += 1;
    if (word.kanji === prevKanji && pos < deck.length) {
      const next = deck[pos] as Word;
      deck[pos] = word;
      word = next;
      pos += 1;
    }
    deckPosRef.current[tier] = pos;
    return word;
  }, []);

  const drawQuestion = useCallback((elapsedMs: number, prevKanji: string | null): Question => {
    const wave = waveOfElapsed(elapsedMs);
    const roll = Math.random();
    if (wave === "easy") {
      /* 日常の罠: 読み4択中心、ときどき意味 */
      const word = drawFromTier(0, prevKanji);
      return wordQuestion(word, roll < 0.25 && word.meaningWrong ? "imi" : "yomi", "normal");
    }
    if (wave === "relax") {
      /* ほっと一息: 同音漢字選びと意味で頭の使い方を変える */
      if (roll < 0.45) {
        if (kanjiPosRef.current >= kanjiDeckRef.current.length) {
          kanjiDeckRef.current = shuffle(KANJI_QS);
          kanjiPosRef.current = 0;
        }
        const q = kanjiDeckRef.current[kanjiPosRef.current] as KanjiQ;
        kanjiPosRef.current += 1;
        return kanjiQuestion(q);
      }
      if (roll < 0.75) {
        if (imiPosRef.current >= imiDeckRef.current.length) {
          imiDeckRef.current = shuffle(IMI_POOL);
          imiPosRef.current = 0;
        }
        const word = imiDeckRef.current[imiPosRef.current] as Word;
        imiPosRef.current += 1;
        return wordQuestion(word, "imi", YOJI.includes(word) ? "yoji" : "normal");
      }
      return wordQuestion(drawFromTier(1, prevKanji), "yomi", "normal");
    }
    /* 山場・ラスト: 今日の5問 → 四字熟語・故事 → 難読（かな並べ混じり） */
    if (dailyQueueRef.current.length > 0) {
      const word = dailyQueueRef.current.shift() as Word;
      if (word.kanji !== prevKanji) {
        dailyCountRef.current += 1;
        const format: Format = dailyCountRef.current % 2 === 1 ? "kana" : "yomi";
        return wordQuestion(word, format, "daily");
      }
      dailyQueueRef.current.push(word);
    }
    const yojiChance = wave === "last" ? 0.45 : 0.3;
    if (roll < yojiChance) {
      const word = drawFromTier(2, prevKanji);
      const format: Format = roll < yojiChance * 0.4 && word.meaningWrong ? "imi"
        : roll < yojiChance * 0.7 ? "kana" : "yomi";
      return wordQuestion(word, format, "yoji");
    }
    const word = drawFromTier(1, prevKanji);
    const goldChance = wave === "last" ? 0.18 : 0.12;
    if (Math.random() < goldChance) {
      return wordQuestion(word, "kana", "gold");
    }
    return wordQuestion(word, Math.random() < 0.4 ? "kana" : "yomi", "normal");
  }, [drawFromTier]);

  const announce = useCallback((q: Question) => {
    const link = connectedChar(tilesRef.current, q.kanji);
    if (q.kind === "gold") setSpeech("金の漢字！×3");
    else if (link) setSpeech(`「${link}」つながり！大胆の代償半分`);
    else if (q.kind === "yoji") setSpeech("四字熟語 ×2");
    else if (q.kind === "daily") setSpeech("今日の5問");
    else if (q.format === "kana") setSpeech("かな並べ ×1.5");
    else if (q.format === "kanji") setSpeech("同音の罠");
    else if (q.format === "imi") setSpeech("意味は？");
  }, []);

  const finish = useCallback(() => {
    const s = stateRef.current;
    setPhase("result");
    beep([660, 880, 1100, 1320], 0.13);
    if (!submittedRef.current) {
      submittedRef.current = true;
      const prevBest = Math.max(
        bestQuery.data?.best?.score ?? 0,
        Number(storage.get("kanji-best2") ?? 0) || 0,
      );
      setIsNewBest(s.score > prevBest && s.score > 0);
      if (s.score > prevBest) storage.set("kanji-best2", String(s.score));
      const payload = {
        score: s.score, correct: s.correct, total: s.total,
        maxCombo: s.maxCombo, rank: rankOf(s.score),
      };
      lastResultRef.current = payload;
      submit.mutate(payload);
    }
  }, [beep, bestQuery.data, submit]);

  const transitionGuarded = useCallback(
    () => performance.now() - phaseChangedAtRef.current < 350,
    [],
  );

  const resetQuestionState = useCallback(() => {
    setPicked(null);
    setEliminated(null);
    setHintedThisQ(false);
    setHintFirst(null);
    setKanaPicked([]);
    hintedRef.current = false;
    lockedRef.current = false;
  }, []);

  const start = useCallback(() => {
    if (transitionGuarded()) return;
    runIdRef.current += 1;
    if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    advanceCallbackRef.current = null;
    pendingAdvanceRef.current = null;
    pausedRef.current = false;
    setPaused(false);
    explanationRef.current = false;
    setExplanation(null);
    submit.reset();
    stateRef.current = { score: 0, correct: 0, total: 0, maxCombo: 0 };
    decksRef.current = TIERS.map((t) => shuffle(t));
    deckPosRef.current = [0, 0, 0];
    kanjiDeckRef.current = shuffle(KANJI_QS);
    kanjiPosRef.current = 0;
    imiDeckRef.current = shuffle(IMI_POOL);
    imiPosRef.current = 0;
    dailyQueueRef.current = [...dailyWords(todayStr())];
    dailyCountRef.current = 0;
    prevWaveRef.current = "easy";
    boldRef.current = false;
    setBold(false); setHintsLeft(HINT_MAX);
    resetQuestionState();
    setAllResults([]); setCopied(false); setNewZukan([]);
    tilesRef.current = []; setTiles([]);
    setSpeech("まるっと、いこう！");
    setScore(0); setCorrect(0); setTotal(0); setCombo(0); setMaxCombo(0);
    setPopup(null); setIsNewBest(false); setMissed([]);
    setFeverLeftMs(0); feverLeftRef.current = 0; elapsedRef.current = 0; penaltyRef.current = 0;
    submittedRef.current = false;
    setRemainMs(GAME_MS);
    /* 最初は日常の罠から。読めそうで読めない一問目 */
    const firstPool = TIER1.slice(0, 8);
    setQuestion(wordQuestion(
      firstPool[Math.floor(Math.random() * firstPool.length)] as Word, "yomi", "normal",
    ));
    setCount(3);
    setPhase("count");
    beep([520], 0.1);
  }, [beep, transitionGuarded, submit, resetQuestionState]);

  const quit = useCallback(() => {
    if (transitionGuarded()) return;
    runIdRef.current += 1;
    if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    advanceCallbackRef.current = null;
    pendingAdvanceRef.current = null;
    pausedRef.current = false;
    setPaused(false);
    explanationRef.current = false;
    setExplanation(null);
    resetQuestionState();
    setPopup(null);
    setFeverLeftMs(0);
    feverLeftRef.current = 0;
    setPhase("title");
  }, [transitionGuarded, resetQuestionState]);

  const pauseGame = useCallback(() => {
    if (pausedRef.current) return;
    if (phase !== "play" && phase !== "count") return;
    pausedRef.current = true;
    pausedAtRef.current = performance.now();
    setPaused(true);
    if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    pendingAdvanceRef.current = advanceCallbackRef.current;
  }, [phase]);

  const resumeGame = useCallback(() => {
    if (!pausedRef.current) return;
    if (performance.now() - pausedAtRef.current < 350) return;
    pausedRef.current = false;
    setPaused(false);
    questionAtRef.current += performance.now() - pausedAtRef.current;
    const pending = pendingAdvanceRef.current;
    pendingAdvanceRef.current = null;
    if (pending) {
      advanceCallbackRef.current = pending;
      advanceTimerRef.current = setTimeout(pending, 300);
    }
  }, []);

  useEffect(() => {
    phaseChangedAtRef.current = performance.now();
  }, [phase]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) pauseGame();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [pauseGame]);

  useEffect(() => {
    if (phase !== "count" || paused) return;
    if (count === 0) {
      elapsedRef.current = 0; penaltyRef.current = 0; feverLeftRef.current = 0;
      lastTickRef.current = performance.now();
      questionAtRef.current = performance.now();
      setPhase("play");
      beep([1040], 0.16);
      return;
    }
    const t = setTimeout(() => { setCount(count - 1); beep([520], 0.1); }, 550);
    return () => clearTimeout(t);
  }, [phase, count, beep, paused]);

  /* タイマー: 解説カード表示中は止まる（学ぶ時間は罰しない） */
  useEffect(() => {
    if (phase !== "play" || paused) return;
    lastTickRef.current = performance.now();
    const iv = setInterval(() => {
      const now = performance.now();
      const delta = Math.min(120, Math.max(0, now - lastTickRef.current));
      lastTickRef.current = now;
      if (explanationRef.current) return;
      elapsedRef.current += delta;
      feverLeftRef.current = Math.max(0, feverLeftRef.current - delta);
      const remain = GAME_MS - elapsedRef.current - penaltyRef.current;
      setRemainMs(Math.max(0, remain));
      setFeverLeftMs(feverLeftRef.current);
      if (remain <= 0) {
        clearInterval(iv);
        finish();
      }
    }, 50);
    return () => clearInterval(iv);
  }, [phase, finish, paused]);

  useEffect(() => {
    if (phase !== "result") return;
    setShownScore(0);
    const t0 = performance.now();
    const iv = setInterval(() => {
      const p = Math.min(1, (performance.now() - t0) / 800);
      setShownScore(Math.round(score * p));
      if (p >= 1) clearInterval(iv);
    }, 30);
    return () => clearInterval(iv);
  }, [phase, score]);

  const advance = useCallback((prevKanji: string) => {
    advanceCallbackRef.current = null;
    resetQuestionState();
    questionAtRef.current = performance.now();
    const next = drawQuestion(elapsedRef.current, prevKanji);
    setQuestion(next);
    announce(next);
  }, [drawQuestion, announce, resetQuestionState]);

  const answer = useCallback((value: string) => {
    if (phase !== "play" || lockedRef.current || pausedRef.current || explanationRef.current) return;
    const now = performance.now();
    if (GAME_MS - elapsedRef.current - penaltyRef.current <= 0) return;
    lockedRef.current = true;
    setPicked(value);
    const s = stateRef.current;
    s.total += 1;
    setTotal(s.total);
    const isFever = feverLeftRef.current > 0;
    const isCorrect = value === question.answer;
    const isBold = boldRef.current;
    const link = connectedChar(tilesRef.current, question.kanji);
    setAllResults((r) => [...r, isCorrect]);
    const runId = runIdRef.current;

    if (isCorrect) {
      const pts = calcPoints(
        now - questionAtRef.current, isFever, isBold,
        question.kind, question.format, hintedRef.current,
      );
      s.score += pts; s.correct += 1;
      setScore(s.score); setCorrect(s.correct);
      tilesRef.current = addTile(tilesRef.current, question.kanji);
      setTiles(tilesRef.current);
      setSpeech(
        question.kind === "gold" ? "金、取った！"
        : question.kind === "daily" ? "クリア！"
        : question.format === "kana" ? "並べられた！"
        : isBold ? "大胆、正解！"
        : "やった！",
      );
      if (NANDOKU_SET.has(question.kanji)) {
        setZukan((z) => {
          if (z.includes(question.kanji)) return z;
          const next = [...z, question.kanji];
          storage.set("kanji-zukan", JSON.stringify(next));
          setNewZukan((n) => [...n, question.kanji]);
          return next;
        });
      }
      if (today5.some((x) => x.kanji === question.kanji)) {
        setDailyCleared((d) => {
          if (d.includes(question.kanji)) return d;
          const next = [...d, question.kanji];
          storage.set(`kanji-daily-${todayStr()}`, JSON.stringify(next));
          return next;
        });
      }
      setCombo((c) => {
        const next = c + 1;
        if (next > s.maxCombo) { s.maxCombo = next; setMaxCombo(next); }
        if (next % 5 === 0) {
          feverLeftRef.current = FEVER_MS;
          setFeverLeftMs(FEVER_MS);
          beep([880, 1100, 1320, 1760], 0.08);
          setSpeech("フィーバー！");
          setPopup({ key: now, text: "フィーバー！", good: true });
        } else {
          beep([880, 1320], 0.07);
          setPopup({ key: now, text: `+${pts}`, good: true });
        }
        return next;
      });
      const doAdvance = () => {
        if (runIdRef.current !== runId) return;
        advance(question.kanji);
      };
      advanceCallbackRef.current = doAdvance;
      advanceTimerRef.current = setTimeout(doAdvance, 650);
    } else {
      setCombo(0);
      feverLeftRef.current = 0;
      setFeverLeftMs(0);
      /* つながり中は大胆の代償が半分。間違えると文字札が1枚割れる */
      const boldPenaltyMs = link ? BOLD_WRONG_PENALTY_MS / 2 : BOLD_WRONG_PENALTY_MS;
      const boldPenaltyScore = link ? BOLD_WRONG_SCORE / 2 : BOLD_WRONG_SCORE;
      penaltyRef.current += isBold ? boldPenaltyMs : WRONG_PENALTY_MS;
      if (isBold) {
        s.score = Math.max(0, s.score - boldPenaltyScore);
        setScore(s.score);
      }
      tilesRef.current = tilesRef.current.slice(0, -1);
      setTiles(tilesRef.current);
      setSpeech(isBold ? "大胆が裏目…" : "悔しい…解説見よ");
      setRemainMs(Math.max(0, GAME_MS - elapsedRef.current - penaltyRef.current));
      setShakeKey((k) => k + 1);
      setMissed((m) =>
        m.some((x) => x.kanji === question.kanji)
          ? m
          : [...m, { kanji: question.kanji, yomi: question.reviewYomi, meaning: question.meaning }],
      );
      beep([220, 165], 0.12);
      setPopup({ key: now, text: isBold ? `−${boldPenaltyScore}・−${boldPenaltyMs / 1000}秒` : "−2秒", good: false });
      /* 解説カード: タイマーを止めて、読み・意味・用例・罠を学ぶ */
      explanationRef.current = true;
      explanationAtRef.current = now;
      setExplanation({ picked: value, question, penaltyLabel: isBold ? `−${boldPenaltyScore}点・−${boldPenaltyMs / 1000}秒` : "−2秒" });
    }
  }, [phase, question, beep, advance, today5]);

  const closeExplanation = useCallback(() => {
    if (!explanation || pausedRef.current) return;
    /* 回答タップの余波で解説が即閉じないよう、開いてすぐの閉じる操作は無視 */
    if (performance.now() - explanationAtRef.current < 700) return;
    explanationRef.current = false;
    setExplanation(null);
    setPopup(null);
    if (GAME_MS - elapsedRef.current - penaltyRef.current <= 0) {
      finish();
      return;
    }
    advance(explanation.question.kanji);
  }, [explanation, advance, finish]);

  const toggleBold = useCallback((next: boolean) => {
    if (phase !== "play" || lockedRef.current || pausedRef.current) return;
    boldRef.current = next;
    setBold(next);
    setSpeech(next ? "大胆 ×2、外すと痛い" : "通常");
  }, [phase]);

  /* ヒント: 有限3回。選択式ははずれを1つ消す、かな並べは最初の拍を教える。得点半分 */
  const useHint = useCallback(() => {
    if (phase !== "play" || lockedRef.current || pausedRef.current) return;
    if (hintsLeft <= 0 || hintedThisQ) return;
    if (question.format === "kana") {
      const first = morae(question.answer)[0];
      if (!first) return;
      setHintFirst(first);
    } else {
      const wrongs = question.choices.filter((c) => c !== question.answer && c !== eliminated);
      if (wrongs.length === 0) return;
      setEliminated(wrongs[Math.floor(Math.random() * wrongs.length)] as string);
    }
    setHintsLeft((n) => n - 1);
    setHintedThisQ(true);
    hintedRef.current = true;
    setSpeech("ヒント！得点半分");
    beep([660], 0.08);
  }, [phase, hintsLeft, hintedThisQ, question, eliminated, beep]);

  useEffect(() => {
    if (phase !== "play") return;
    const wave = waveOfRemain(remainMs);
    if (wave === prevWaveRef.current) return;
    prevWaveRef.current = wave;
    if (wave === "relax") setSpeech("ほっと一息");
    else if (wave === "peak") setSpeech("難読の山場");
    else if (wave === "last") setSpeech("ラスト10秒！");
  }, [phase, remainMs]);

  const kanaInput = kanaPicked.map((i) => question.tiles[i] ?? "").join("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) {
        if (["1", "2", "3", "4", "Enter", " "].includes(e.key)) e.preventDefault();
        return;
      }
      if (explanationRef.current && (e.key === "Enter" || e.key === " ")) {
        if (!(e.target instanceof HTMLButtonElement)) closeExplanation();
        return;
      }
      const idx = ["1", "2", "3", "4"].indexOf(e.key);
      if (idx >= 0 && question.format !== "kana") {
        const v = question.choices[idx];
        if (v !== undefined && v !== eliminated) answer(v);
      }
      if (question.format === "kana" && phase === "play" && !lockedRef.current) {
        if (e.key === "Backspace") setKanaPicked((p) => p.slice(0, -1));
        if (e.key === "Enter" && kanaInput.length > 0 &&
            !(e.target instanceof HTMLButtonElement)) answer(kanaInput);
      }
      if (e.key === "Enter" && (phase === "title" || phase === "result") &&
          !(e.target instanceof HTMLButtonElement)) start();
      if (e.key === "Escape" && (phase === "play" || phase === "count")) quit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [answer, question, phase, start, quit, eliminated, kanaInput, closeExplanation]);

  const remainSec = Math.ceil(remainMs / 1000);
  const wave = waveOfRemain(remainMs);
  const mood: Mood =
    picked !== null ? (picked === question.answer ? "happy" : "sad")
    : fever || wave === "peak" || wave === "last" ? "doki"
    : "normal";
  const linkChar = phase === "play" ? connectedChar(tiles, question.kanji) : null;
  const dailyClearedCount = today5.filter((x) => dailyCleared.includes(x.kanji)).length;
  const shareText = buildShareText({
    results: allResults, score, rank: rankOf(score),
    dailyCleared: dailyClearedCount, dateText,
  });
  const copyShare = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      setCopied(true);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = shareText;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); setCopied(true); } catch { setCopied(false); }
      ta.remove();
    }
  }, [shareText]);
  const timeRatio = remainMs / GAME_MS;
  const rank = rankOf(score);
  const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0;

  const frameBtn = {
    border: "3px solid var(--ink)",
    borderRadius: 12,
    boxShadow: "0 3px 0 var(--ink)",
    fontWeight: 800,
  } as const;

  const choiceFont = (text: string) =>
    question.format === "imi" ? (text.length > 12 ? 15 : 17) : 20;
  /* 次に何をすればいいか、常に見える一文 */
  const nextAction =
    phase === "count" ? "まもなく開始"
    : explanation ? "解説 → つぎへ"
    : picked !== null && picked === question.answer ? "○ 正解！"
    : picked !== null ? "× 不正解"
    : question.format === "kana" ? "かなを順に押そう"
    : question.format === "imi" ? "意味を選ぼう"
    : question.format === "kanji" ? "漢字を選ぼう"
    : "読みを選ぼう";

  return (
    <div style={{ background: "var(--paper)" }} className="min-h-full">
      <OneScreen maxWidth={430}>
        <OneScreen.Fill>
          <div
            className="relative mx-auto flex h-full w-full flex-col overflow-hidden"
            style={{
              background: "var(--paper)",
              color: "var(--ink)",
              lineHeight: 1.6,
            }}
          >
            <StreetBackdrop fever={fever && phase === "play"} />
            {phase === "title" && (
              <main className="relative z-10 flex min-h-0 flex-1 flex-col">
               <div className="min-h-0 flex-1 overflow-y-auto px-7 pt-safe">
                <div className="flex items-start justify-between pt-3">
                  <div style={{ fontSize: 14, fontWeight: 800, background: "var(--paper)", border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", padding: "5px 12px" }}>
                    {bestScore > 0 ? `ベスト ${bestScore.toLocaleString()}（${bestRank}）` : "記録なし"}
                  </div>
                  <button type="button" aria-label={soundOn ? "音を消す" : "音を出す"}
                    onClick={() => {
                      const next = !soundOn;
                      setSoundOn(next);
                      storage.set("kanji-sound", next ? "on" : "off");
                    }}
                    className="tag-press" style={{ border: "2.5px solid var(--ink)", borderRadius: 12, background: "var(--paper)", boxShadow: "0 3px 0 var(--ink)", fontSize: 14, fontWeight: 700, padding: "4px 12px" }}>
                    音 {soundOn ? "あり" : "なし"}
                  </button>
                </div>

                <h1 className="mt-5 text-center" style={{ fontSize: 32, lineHeight: 1.25, fontWeight: 900, letterSpacing: "-0.02em", textShadow: "3px 3px 0 var(--yellow)" }}>
                  読めそうで、<br />
                  <span style={{ color: "var(--blue-dark)" }}>読めない。</span>
                </h1>
                <p className="mx-auto mt-3 text-center" style={{ fontSize: 16, fontWeight: 800, lineHeight: 1.6, maxWidth: 316, whiteSpace: "nowrap", background: "var(--paper)", border: "2.5px solid var(--ink)", boxShadow: "0 3px 0 var(--ink)", borderRadius: 12, padding: "4px 8px" }}>
                  60秒、漢字の読みを選ぶゲーム。
                </p>
                <HowToSteps />
                <p className="mx-auto mb-4 mt-3 text-center" style={{ fontSize: 13, fontWeight: 700, lineHeight: 1.55, maxWidth: 330, color: "var(--ink-soft)" }}>
                  正解の漢字は文字札に残る。次の問題と字がつながると
                  大胆の代償が半分、間違えると札が1枚割れる。
                </p>

                <div className="mt-5" aria-label="例題: 汎用。はんようと、ぼんよう、どちらが正しい読みでしょう">
                  <Board mood="doki" shakeKey={0} birdSize={64} height="clamp(104px, 19vh, 160px)">
                    <span style={{ fontSize: 76, fontWeight: 900, lineHeight: 1.1, color: "var(--ink)" }}>汎用</span>
                    </Board>
                  <p className="mt-4 text-center">
                    <SpeechBubble>まるっと、いこう！</SpeechBubble>
                  </p>
                </div>

                <div className="mt-4"
                  aria-label={`今日の5問 ${dateText}`}>
                  <div className="flex items-center justify-between">
                    <span style={{ fontSize: 17, fontWeight: 800 }}>今日の5問</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-soft)" }}>クリア {dailyClearedCount}/5</span>
                  </div>
                  <div className="mt-2 grid grid-cols-5 gap-2">
                    {today5.map((x) => {
                      const cleared = dailyCleared.includes(x.kanji);
                      return (
                        <span key={x.kanji} className="text-center" style={{
                          border: "2.5px solid var(--ink)", borderRadius: 12, padding: "8px 4px", boxShadow: "0 3px 0 var(--ink)",
                          fontSize: x.kanji.length > 2 ? 12 : 17, fontWeight: 700, lineHeight: 1.2, whiteSpace: "nowrap",
                          background: cleared ? "var(--blue-dark)" : "var(--paper)",
                          color: cleared ? "var(--paper)" : "var(--ink)",
                        }}>
                          {x.kanji}{cleared ? " ○" : ""}
                        </span>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2">
                  <span style={{ fontSize: 14, fontWeight: 800 }}>
                    図鑑 {zukan.length}/{NANDOKU.length}・段位 {danOf(bestScore)}
                  </span>
                  <button type="button" onClick={() => setShowZukan((v) => !v)}
                    aria-expanded={showZukan}
                    style={{ border: "2px solid var(--ink)", borderRadius: 12, background: "var(--paper)", fontSize: 14, fontWeight: 700, padding: "4px 12px" }}>
                    図鑑を{showZukan ? "閉じる" : "見る"}
                  </button>
                </div>
                {showZukan && (
                  <div className="pop-in mt-2 grid grid-cols-5 gap-2" aria-label="難読図鑑">
                    {NANDOKU.map((x) => {
                      const got = zukan.includes(x.kanji);
                      return (
                        <span key={x.kanji} className="text-center" style={{
                          border: "2.5px solid var(--ink)", borderRadius: 12, padding: "8px 4px", boxShadow: "0 3px 0 var(--ink)",
                          fontSize: x.kanji.length > 2 ? 12 : 17, fontWeight: 700, lineHeight: 1.2, whiteSpace: "nowrap",
                          background: "var(--paper)", color: got ? "var(--ink)" : "var(--ink-soft)",
                        }}>
                          {got ? x.kanji : "？"}
                        </span>
                      );
                    })}
                  </div>
                )}

                               </div>
                <div className="px-7 pb-safe">
                 <div className="pb-4 pt-3">
                  <button type="button" onClick={start} className="tag-press"
                    style={{ ...frameBtn, boxShadow: "0 5px 0 var(--ink)", background: "var(--blue-dark)", color: "var(--paper)", fontSize: 22, lineHeight: 1.2, width: "100%", padding: "12px 0" }}>
                    スタート
                  </button>
                  <button type="button"
                    onClick={() => setTestResult(runSelfTest())}
                    style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)", width: "100%", padding: "10px 0 2px", textDecoration: "underline", textUnderlineOffset: 4 }}>
                    自己テストを走らせる
                  </button>
                  {testResult && (
                    <ul className="pop-in mt-1" style={{ border: "2px solid var(--ink)", borderRadius: 12, background: "var(--paper)", padding: "12px 16px" }}
                      aria-label="自己テスト結果">
                      {testResult.map((r) => (
                        <li key={r.label} style={{ fontSize: 14, fontWeight: 400, color: r.ok ? "var(--blue-dark)" : "var(--coral)" }}>
                          {r.ok ? "○" : "×"} {r.label}
                        </li>
                      ))}
                      <li style={{ fontSize: 14, fontWeight: 800 }}>
                        {testResult.every((r) => r.ok) ? "ぜんぶ合格！" : "不合格あり"}
                      </li>
                    </ul>
                  )}
                 </div>
                </div>
              </main>
            )}

            {(phase === "count" || phase === "play") && (
              <main className="relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto px-7 pb-safe pt-safe"
                onContextMenu={(e) => e.preventDefault()}>
                <div className="flex items-stretch justify-between gap-2 pt-3" aria-label={`のこり${phase === "count" ? 60 : remainSec}秒、${score}点、正解${correct}問`}>
                  <div style={{ background: "var(--paper)", border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", padding: "2px 14px" }}>
                    <div style={{ fontSize: 32, lineHeight: 1.2, fontWeight: 900 }}>{score.toLocaleString()}<span style={{ fontSize: 14 }}>点</span>
                      <span style={{ fontSize: 13, fontWeight: 800, color: "var(--blue-dark)", marginLeft: 8 }}>○{correct}</span>
                    </div>
                  </div>
                  <div className="text-center" style={{ background: remainSec <= 10 && phase === "play" ? "var(--yellow)" : "var(--paper)", border: "3px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", padding: "2px 16px" }}>
                    <div style={{ fontSize: 32, lineHeight: 1.2, fontWeight: 900, color: "var(--ink)" }}>
                      {phase === "count" ? 60 : remainSec}
                      <span style={{ fontSize: 14 }}>秒</span>
                    </div>
                  </div>
                </div>

                <div className="mt-2 w-full overflow-hidden"
                  style={{ height: 13, border: "3px solid var(--ink)", borderRadius: 12, background: "var(--paper)", boxShadow: "0 3px 0 var(--ink)" }}
                  role="progressbar" aria-label="のこり時間" aria-valuenow={remainSec} aria-valuemin={0} aria-valuemax={60}>
                  <div style={{
                    height: "100%",
                    width: `${(phase === "count" ? 1 : timeRatio) * 100}%`,
                    background: remainSec <= 10 && phase === "play" ? "var(--blue-dark)" : "var(--blue)",
                    transition: "width 0.06s linear",
                  }} />
                </div>

                <div className="mt-2 flex min-h-9 flex-wrap items-center justify-between gap-2">
                  <div className="pointer-events-none flex items-center gap-2" aria-label={`コンボ ${combo}`}>
                    {Array.from({ length: 5 }, (_, i) => (
                      <span key={i} className="rounded-full" style={{
                        width: 13, height: 13, border: "2.5px solid var(--ink)",
                        background: fever || combo % 5 > i || (combo > 0 && combo % 5 === 0) ? "var(--yellow)" : "var(--paper)",
                        boxShadow: fever ? "0 0 0 3px var(--yellow)" : "none",
                      }} />
                    ))}
                    <span style={{ fontSize: 14, fontWeight: 800, marginLeft: 4 }}>
                      {combo >= 2 ? `×${combo}` : ""}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {fever && (
                      <span className="fever-pulse" style={{
                        border: "2.5px solid var(--ink)", borderRadius: 12, background: "var(--blue-dark)", color: "var(--paper)",
                        boxShadow: "0 3px 0 var(--ink)", fontSize: 14, fontWeight: 800, padding: "4px 12px",
                      }}>
                        フィーバー {Math.ceil(feverLeftMs / 1000)}
                      </span>
                    )}
                    <button type="button" onClick={pauseGame} aria-label="一時停止"
                      className="tag-press" style={{ border: "2.5px solid var(--ink)", borderRadius: 12, background: "var(--paper)", boxShadow: "0 3px 0 var(--ink)", fontSize: 14, fontWeight: 700, padding: "4px 12px" }}>
                      とめる
                    </button>
                    <button type="button" onClick={quit} aria-label="やめてタイトルへ戻る"
                      className="tag-press" style={{ border: "2.5px solid var(--ink)", borderRadius: 12, background: "var(--paper)", boxShadow: "0 3px 0 var(--ink)", fontSize: 14, fontWeight: 700, padding: "4px 12px" }}>
                      やめる
                    </button>
                  </div>
                </div>

                <div className="mt-2 flex items-center gap-2" style={{ minHeight: 32 }} aria-live="polite">
                  <SpeechBubble>{speech}</SpeechBubble>
                </div>

                <div className="mt-1 text-center" role="status" aria-live="polite" style={{
                  fontSize: 14, fontWeight: 800, lineHeight: 1.5,
                  color: explanation || (picked !== null && picked !== question.answer)
                    ? "var(--coral)" : "var(--ink-soft)",
                }}>
                  {nextAction}
                </div>

                <div className="relative z-[25] mt-6 flex-1" style={{ minHeight: 76 }}>
                  <Board mood={mood} shakeKey={shakeKey} birdSize={64} height="100%" fever={fever} celebrate={picked !== null && picked === question.answer}>
                    {phase === "count" ? (
                      <div key={count} className="count-zoom" style={{ fontSize: 22, fontWeight: 900 }} aria-live="assertive">
                        {count > 0 ? count : "ゴー！"}
                      </div>
                    ) : (
                      <>
                        <span style={{
                          fontSize: 14, fontWeight: 800, color: "var(--ink)", letterSpacing: "0.04em",
                          background: question.kind === "gold" ? "var(--yellow)" : "var(--paper)", border: "2.5px solid var(--ink)", borderRadius: 12,
                          boxShadow: "0 2px 0 var(--ink)", padding: "2px 10px", transform: "rotate(-1.5deg)",
                        }}>
                          {FORMAT_LABEL[question.format]}
                          {question.kind === "gold" ? " 金×3"
                            : question.kind === "yoji" ? " ×2"
                            : question.kind === "daily" ? " 今日5"
                            : question.format === "kana" ? " ×1.5" : ""}
                        </span>
                        <span key={question.id} className="chalk-in text-center" aria-live="polite"
                          aria-label={`問題 ${question.boardText}`}
                          style={{
                            fontSize: question.format === "kanji"
                              ? 24
                              : question.boardText.length >= 4 ? "min(62px, 9vh)" : "min(76px, 10vh)",
                            fontWeight: 900, lineHeight: 1.15, letterSpacing: "0.04em",
                            color: "var(--ink)",
                            borderBottom: question.kind === "gold" ? "4px solid var(--yellow)" : "none",
                          }}>
                          {question.boardText}
                        </span>
                        <span className="text-center" style={{
                          fontSize: 16, fontWeight: 800, lineHeight: 1.45, minHeight: 26, color: "var(--ink)",
                          marginRight: 36, background: "var(--paper)", border: "2.5px solid var(--ink)",
                          borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", padding: "4px 12px",
                          transform: "rotate(-0.8deg)", maxWidth: "94%", whiteSpace: "pre-line",
                        }}>
                          {picked !== null && picked === question.answer
                            ? `○ ${question.explainTitle}`
                            : question.subText}
                        </span>
                      </>
                    )}
                    {picked !== null && picked === question.answer && <BrushMaru />}
                    {picked !== null && picked !== question.answer && <BrushCross />}
                  </Board>
                  {popup && (
                    <div key={popup.key} className="float-up pointer-events-none absolute" aria-hidden="true"
                      style={{
                        left: "38%", top: 6, fontSize: 22, fontWeight: 900,
                        color: popup.good ? "var(--blue-dark)" : "var(--coral)",
                      }}>
                      {popup.text}
                    </div>
                  )}
                </div>

                <div className="mt-2 flex items-center gap-1" style={{ minHeight: 34 }}
                  aria-label={tiles.length ? `文字札 ${tiles.join("、")}${linkChar ? `。「${linkChar}」でつながり、大胆の代償は半分` : ""}` : "文字札はまだない。正解すると漢字が札として残る"}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: "var(--ink-soft)", flex: "none" }}>札</span>
                  {tiles.length === 0 && (
                    <span style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-soft)" }}>正解で漢字が残る</span>
                  )}
                  {tiles.map((t, i) => {
                    const linked = linkChar !== null && kanjiChars(t).includes(linkChar);
                    return (
                      <span key={`${t}-${i}`} className="pop-in text-center" style={{
                        flex: "0 1 72px", minWidth: 34, overflow: "hidden", whiteSpace: "nowrap",
                        border: "2.5px solid var(--ink)", borderRadius: 12, padding: "3px 1px",
                        boxShadow: linked ? "0 0 0 3px var(--yellow)" : "0 2px 0 var(--ink)",
                        background: linked ? "var(--yellow)" : "var(--paper)",
                        fontSize: t.length > 2 ? 11 : 14, fontWeight: 800, lineHeight: 1.3,
                      }}>{t}</span>
                    );
                  })}
                </div>

                <div className="mt-1 grid grid-cols-3 gap-2" aria-label="賭けとヒント">
                  <button type="button" onClick={() => toggleBold(false)} aria-pressed={!bold}
                    disabled={phase === "count" || picked !== null || paused}
                    className="tag-press" style={{ border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", background: !bold ? "var(--blue-dark)" : "var(--paper)", color: !bold ? "var(--paper)" : "var(--ink)", fontSize: 14, fontWeight: 700, padding: "8px 4px" }}>
                    通常
                  </button>
                  <button type="button" onClick={() => toggleBold(true)} aria-pressed={bold} aria-label={linkChar ? `大胆。${linkChar}のつながりで代償半分。当たれば2倍、外すとマイナス50点と2秒` : "大胆。当たれば2倍、外すとマイナス100点と4秒"}
                    disabled={phase === "count" || picked !== null || paused}
                    className="tag-press" style={{ border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", background: bold ? "var(--yellow)" : "var(--paper)", color: "var(--ink)", fontSize: 14, fontWeight: 700, padding: "8px 4px" }}>
                    大胆 ×2{linkChar ? " 代償半分" : ""}
                  </button>
                  <button type="button" onClick={useHint} aria-label={`ヒント。残り${hintsLeft}回、得点は半分`}
                    disabled={phase === "count" || picked !== null || paused || hintsLeft <= 0 || hintedThisQ}
                    className="tag-press" style={{ border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", background: "var(--paper)", color: "var(--ink)", fontSize: 14, fontWeight: 700, padding: "8px 4px", opacity: hintsLeft <= 0 || hintedThisQ ? 0.45 : 1 }}>
                    ヒント 残{hintsLeft}
                  </button>
                </div>
                {phase === "play" && question.format === "kana" ? (
                  <div className="mt-auto pb-4 pt-2" aria-label="かな並べ入力">
                    <div className="text-center" aria-live="polite" style={{
                      border: "3px solid var(--ink)", borderRadius: 12, background: "var(--paper)",
                      boxShadow: "0 4px 0 var(--ink)", transform: "rotate(-0.5deg)",
                      minHeight: 56, display: "flex", alignItems: "center", justifyContent: "center",
                      fontSize: 22, fontWeight: 900, letterSpacing: "0.08em", padding: "4px 8px",
                    }}>
                      {kanaInput || (hintFirst ? `${hintFirst}…` : "＿ ＿ ＿")}
                    </div>
                    <div className="mt-2 flex flex-wrap justify-center gap-2">
                      {question.tiles.map((tile, i) => {
                        const used = kanaPicked.includes(i);
                        return (
                          <button key={`${question.id}-tile-${i}`} type="button"
                            aria-label={`かな ${tile}`}
                            disabled={used || picked !== null || paused}
                            onClick={() => setKanaPicked((p) => [...p, i])}
                            className="tag-press"
                            style={{
                              ...frameBtn, boxShadow: "0 4px 0 var(--ink)", background: "var(--paper)", fontSize: 22,
                              width: 56, height: 56, padding: 0,
                              opacity: used ? 0.3 : 1,
                            }}>
                            {tile}
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <button type="button" aria-label="ひとつ消す"
                        disabled={kanaPicked.length === 0 || picked !== null || paused}
                        onClick={() => setKanaPicked((p) => p.slice(0, -1))}
                        className="tag-press" style={{ border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", background: "var(--paper)", fontSize: 17, fontWeight: 700, padding: "12px 0" }}>
                        消す
                      </button>
                      <button type="button" aria-label="こたえる"
                        disabled={kanaInput.length === 0 || picked !== null || paused}
                        onClick={() => answer(kanaInput)}
                        className="tag-press" style={{ ...frameBtn, boxShadow: "0 4px 0 var(--ink)", background: "var(--blue-dark)", color: "var(--paper)", fontSize: 20, lineHeight: 1.4, padding: "14px 0", opacity: kanaInput.length === 0 ? 0.45 : 1 }}>
                        こたえる
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-auto grid grid-cols-2 gap-2 pb-4 pt-2">
                    {(phase === "count" ? ["？", "？", "？", "？"] : question.choices).map((v, i) => {
                      const isAnswer = v === question.answer;
                      const isPicked = v === picked;
                      const isEliminated = v === eliminated && picked === null;
                      const bg = picked === null || phase === "count"
                        ? "var(--paper)"
                        : isAnswer ? "var(--blue-dark)" : isPicked ? "var(--coral)" : "var(--paper)";
                      return (
                        <button key={`${question.id}-${i}`} type="button"
                          aria-label={phase === "count" ? `選択肢 ${i + 1}` : isEliminated ? `選択肢 ${v}（ヒントではずれ）` : `選択肢 ${v}`}
                          disabled={phase === "count" || picked !== null || paused || isEliminated}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.preventDefault();
                            answer(v);
                          }}
                          onClick={(e) => {
                            if (e.detail === 0) answer(v);
                          }}
                          className="tag-press"
                          style={{
                            ...frameBtn, boxShadow: "0 4px 0 var(--ink)", background: bg,
                            color: picked !== null && (isAnswer || isPicked) ? "var(--paper)" : "var(--ink)",
                            fontSize: choiceFont(v),
                            lineHeight: 1.4, padding: "6px 8px 6px 38px", position: "relative",
                            minHeight: 72, overflow: "hidden",
                            opacity: isEliminated ? 0.35 : 1,
                            textDecoration: isEliminated ? "line-through" : "none",
                          }}>
                          <span aria-hidden="true" style={{
                            position: "absolute", left: 7, top: "50%", transform: "translateY(-50%)",
                            width: 20, height: 20, borderRadius: "50%", lineHeight: "17px",
                            background: "var(--paper)", border: "2.5px solid var(--ink)",
                            fontSize: 12, fontWeight: 900, color: "var(--ink)",
                          }}>{i + 1}</span>
                          {v}
                                                                                                      </button>
                      );
                    })}
                  </div>
                )}

                {explanation && (
                  <div className="absolute inset-x-0 bottom-0 z-40 px-4 pb-safe" role="dialog" aria-label="解説">
                    <div className="pop-in" style={{
                      background: "var(--paper)", border: "3.5px solid var(--ink)",
                      borderTop: "12px solid var(--coral)",
                      borderRadius: 12, padding: "16px", boxShadow: "0 6px 0 var(--ink)",
                      maxHeight: "62vh", overflowY: "auto",
                    }}>
                      <div className="flex items-baseline justify-between gap-2">
                        <span style={{ fontSize: 22, fontWeight: 900, lineHeight: 1.4, color: "var(--coral)" }}>× 不正解</span>
                        <span style={{ fontSize: 13, fontWeight: 800, color: "var(--ink-soft)" }}>⏸ {explanation.penaltyLabel}</span>
                      </div>
                      <div style={{
                        marginTop: 10, background: "var(--blue-dark)", color: "var(--paper)", border: "3px solid var(--ink)",
                        borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", padding: "10px 14px",
                      }}>
                        <div style={{ fontSize: 28, fontWeight: 900, lineHeight: 1.35 }}>
                          {explanation.question.explainTitle}
                        </div>
                      </div>
                      <p style={{ fontSize: 17, fontWeight: 800, lineHeight: 1.7, marginTop: 14 }}>
                        {explanation.question.meaning}
                      </p>
                      <p style={{
                        fontSize: 16, fontWeight: 700, lineHeight: 1.75, marginTop: 10,
                        borderLeft: "6px solid var(--coral)", paddingLeft: 12,
                      }}>
                        理由：{explanation.question.trap}
                      </p>
                      <button type="button" onClick={closeExplanation} className="tag-press"
                        style={{ ...frameBtn, boxShadow: "0 4px 0 var(--ink)", background: "var(--blue-dark)", color: "var(--paper)", fontSize: 20, lineHeight: 1.4, width: "100%", padding: "16px 0", marginTop: 18 }}>
                        つぎへ
                      </button>
                    </div>
                  </div>
                )}

                {paused && (
                  <div className="absolute inset-0 z-50 flex items-center justify-center px-4"
                    style={{ background: "rgba(34, 48, 60, 0.72)" }} role="dialog" aria-label="一時停止中">
                    <div className="w-full text-center" style={{
                      background: "var(--paper)", border: "3.5px solid var(--ink)",
                      borderTop: "12px solid var(--blue-dark)", boxShadow: "0 6px 0 var(--ink)",
                      borderRadius: 12, padding: "24px 16px",
                    }}>
                      <div style={{ fontSize: 22, fontWeight: 800 }}>いちじていし中</div>
                      <button type="button" onClick={resumeGame}
                        style={{ ...frameBtn, background: "var(--blue-dark)", color: "var(--paper)", fontSize: 17, width: "100%", padding: "12px 0", marginTop: 16 }}>
                        つづける
                      </button>
                      <button type="button" onClick={quit}
                        style={{ border: "2px solid var(--ink)", borderRadius: 12, background: "var(--paper)", fontSize: 17, fontWeight: 700, width: "100%", padding: "12px 0", marginTop: 12 }}>
                        タイトルへ
                      </button>
                    </div>
                  </div>
                )}
              </main>
            )}

            {phase === "result" && (
              <main className="relative z-10 flex min-h-0 flex-1 flex-col">
               <div className="min-h-0 flex-1 overflow-y-auto px-7 pt-safe">
                <div className="relative pt-3 text-center">
                  <div style={{ fontSize: 22, fontWeight: 900, textShadow: "2.5px 2.5px 0 var(--yellow)" }}>おわり！</div>
                  {isNewBest && (
                    <span className="pop-in inline-block" style={{
                      fontSize: 14, fontWeight: 800, color: "var(--blue-dark)",
                      padding: "4px 12px", marginTop: 8,
                    }}>
                      ベスト更新！
                    </span>
                  )}
                  <div className="stamp-in pointer-events-none absolute" aria-label={`ランク ${rank}`}
                    style={{
                      right: 2, top: 8, width: 72, height: 72, borderRadius: "50%", zIndex: 2,
                      border: "4px solid var(--blue-dark)", color: "var(--blue-dark)", boxShadow: "0 4px 0 var(--ink)",
                      display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                      background: "var(--paper)",
                    }}>
                    <span style={{ fontSize: 12, fontWeight: 800, lineHeight: 1.2 }}>ランク</span>
                    <span style={{ fontSize: 32, fontWeight: 900, lineHeight: 1.1 }}>{rank}</span>
                  </div>
                </div>

                <div className="mt-8">
                  <Board mood={rank === "S" || rank === "A" ? "happy" : "sad"} shakeKey={0} birdSize={64} height="clamp(96px, 19vh, 168px)" celebrate={rank === "S" || rank === "A"}>
                    <svg width="110" height="110" viewBox="0 0 110 110" role="img" aria-label="はなまる">
                      <g fill="none" stroke="var(--blue-dark)" strokeWidth="6" strokeLinecap="round">
                        <circle cx="55" cy="55" r="26" />
                        {Array.from({ length: 8 }, (_, i) => {
                          const a = (i * Math.PI) / 4;
                          const x1 = 55 + Math.cos(a) * 34;
                          const y1 = 55 + Math.sin(a) * 34;
                          const x2 = 55 + Math.cos(a) * 48;
                          const y2 = 55 + Math.sin(a) * 48;
                          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} />;
                        })}
                      </g>
                    </svg>
                  </Board>
                </div>

                <div className="mt-4 text-center">
                  <span style={{ fontSize: 32, fontWeight: 900, lineHeight: 1.2, textShadow: "3px 3px 0 var(--yellow)" }}>{shownScore.toLocaleString()}</span>
                  <span style={{ fontSize: 17, fontWeight: 800 }}>てん</span>
                </div>
                <p className="text-center" style={{ fontSize: 14, fontWeight: 700, color: "var(--ink-soft)" }}>
                  ベスト {Math.max(bestScore, score).toLocaleString()}てん・段位 {danOf(score)}
                  {bestQuery.data?.best ? `・${bestQuery.data.best.plays}かい目` : ""}
                </p>
                {(() => {
                  const idx = RANK_TABLE.findIndex((r) => r.rank === rank);
                  const next = idx > 0 ? RANK_TABLE[idx - 1] : undefined;
                  if (!next) {
                    return (
                      <p className="text-center" style={{ fontSize: 17, fontWeight: 800, color: "var(--blue-dark)" }}>
                        最高ランク！
                      </p>
                    );
                  }
                  const gap = next.min - score;
                  return (
                    <p className="text-center" style={{ fontSize: 17, fontWeight: 800, color: "var(--blue-dark)" }}>
                      あと{gap.toLocaleString()}点で{next.rank}
                    </p>
                  );
                })()}
                <p className="text-center" style={{ fontSize: 14, fontWeight: 800, color: "var(--ink-soft)" }}>
                  今日の5問 {dailyClearedCount}/5・図鑑 {zukan.length}/{NANDOKU.length}
                  {newZukan.length > 0 ? `（＋${newZukan.join("・")}）` : ""}
                </p>
                <p className="mt-2 text-center">
                  <SpeechBubble>{rank === "S" || rank === "A" ? "やった！まるっと読めた！" : "悔しい…！次は一緒に取り返そ"}</SpeechBubble>
                </p>

                <p className="mt-4 text-center" style={{ fontSize: 15, fontWeight: 800, color: "var(--ink-soft)" }}>
                  ○ {correct}/{total}・{accuracy}%・最大×{maxCombo}
                </p>

                {missed.length > 0 ? (
                  <div className="mt-3" aria-label="まちがえた漢字の復習">
                    <div style={{ fontSize: 14, fontWeight: 800 }}>× ふくしゅう</div>
                    <div className="mt-2 flex flex-col gap-2">
                      {missed.slice(0, 6).map((m) => (
                        <div key={m.kanji} style={{
                          border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)",
                          padding: "8px 12px", background: "var(--paper)",
                        }}>
                          <span style={{ fontSize: 17, fontWeight: 800 }}>{m.kanji}＝{m.yomi}</span>
                          <span style={{ fontSize: 15, fontWeight: 400, lineHeight: 1.7, color: "var(--ink-soft)" }}>　{m.meaning}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : total > 0 ? (
                  <p className="mt-3 text-center" style={{ fontSize: 17, fontWeight: 800, color: "var(--blue-dark)" }}>
                    ぜんぶ正解！すごい！
                  </p>
                ) : null}

                <div className="mt-4">
                  <button type="button" onClick={copyShare} className="tag-press"
                    style={{ border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", background: "var(--paper)", color: "var(--ink)", fontSize: 14, fontWeight: 700, width: "100%", padding: "8px 0" }}>
                    {copied ? "コピーした！" : "挑戦状をコピー"}
                  </button>
                </div>

                               </div>
                <div className="px-7 pb-safe">
                 <div className="pb-4 pt-3">
                  {submit.isPending && (
                    <p className="text-center" style={{ fontSize: 14, fontWeight: 700 }} aria-live="polite">
                      保存中…
                    </p>
                  )}
                  {submit.isError && (
                    <div className="mb-3 flex items-center justify-between gap-3" role="alert"
                      style={{ border: "2px solid var(--ink)", borderRadius: 12, background: "var(--paper)", padding: "8px 12px" }}>
                      <span style={{ fontSize: 14, fontWeight: 800 }}>記録を保存できなかった</span>
                      <button type="button" disabled={submit.isPending}
                        onClick={() => {
                          const payload = lastResultRef.current;
                          if (payload) submit.mutate(payload);
                        }}
                        style={{ border: "2px solid var(--ink)", borderRadius: 12, background: "var(--paper)", fontSize: 14, fontWeight: 700, padding: "4px 12px" }}>
                        再試行
                      </button>
                    </div>
                  )}
                  <div className="flex gap-3">
                    <button type="button" onClick={start} className="tag-press"
                      style={{ ...frameBtn, boxShadow: "0 5px 0 var(--ink)", background: "var(--blue-dark)", color: "var(--paper)", fontSize: 17, lineHeight: 1.2, flex: 1, padding: "12px 0" }}>
                      もういっかい
                    </button>
                    <button type="button" onClick={quit} className="tag-press"
                      style={{ border: "2.5px solid var(--ink)", borderRadius: 12, boxShadow: "0 3px 0 var(--ink)", background: "var(--paper)", fontSize: 17, fontWeight: 700, flex: 1, padding: "12px 0" }}>
                      タイトルへ
                    </button>
                  </div>
                 </div>
                </div>
              </main>
            )}
            <BookSpineRow />
          </div>
        </OneScreen.Fill>
      </OneScreen>
    </div>
  );
}

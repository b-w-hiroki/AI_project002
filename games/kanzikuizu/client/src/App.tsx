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
/* あおまる基準v2（ゲーム色#3f9fd8）透過PNG base64埋め込み。外部リクエストなし */
const AOMARU_SIDE = "data:image/png;base64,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";
const AOMARU_SMILE = "data:image/png;base64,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";
const AOMARU_WORRIED = "data:image/png;base64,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";
const AOMARU_SURPRISED = "data:image/png;base64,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";
function Aomaru({ size, mood }: { size: number; mood: Mood }) {
  const src = mood === "happy" ? AOMARU_SMILE : mood === "sad" ? AOMARU_WORRIED : mood === "doki" ? AOMARU_SURPRISED : AOMARU_SIDE;
  return (
    <img
      className={`aomaru-${mood}`}
      src={src}
      alt=""
      aria-hidden="true"
      draggable={false}
      style={{ width: size * 0.85, height: "auto", display: "block", pointerEvents: "none" }}
    />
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

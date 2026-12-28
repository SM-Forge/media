import {
  isSensitive,
  SENSITIVE_LABELS,
  speaksToAi,
  type SensitiveKind,
  type StoredMark,
} from "@media/schema";
import { saidIn } from "./topics-words.js";

// Whether a topic is sensitive (#399): what the AI said about it, and then a
// plain look at the words, which can only add the mark. The words are those
// that hardly mean anything else in another of these languages; the AI judges
// the rest ("court" is a short film in French). A `*` stands for any ending.

const list = (...rows: string[]) =>
  rows
    .join(",")
    .split(",")
    .map((w) => w.trim())
    .map((w) =>
      w.endsWith("*")
        ? ([w.slice(0, -1), true] as const)
        : ([w, false] as const),
    );

const WORDS: readonly (readonly [
  SensitiveKind,
  readonly (readonly [string, boolean])[],
])[] = [
  [
    "death_disaster",
    list(
      "dead, death, deaths, deadly, died, dies, dying, killed, killer, killing, kills, murder*, suicid*, fatal, fatalities, massacre*, manslaughter, homicid*, funeral*, corpse*, casualties, victim*, survivors, tragedy, tragic, disaster*, catastroph*, earthquake*, tsunami*, wildfire*, hurricane*, plane crash, car crash, shipwreck*, drowned, explosion*, mass shooting, shooting victims, terror attack, hostage*, famine*",
      "mort, morts, morte, mortel*, décès, décédé*, tué, tués, tuée, tuer, meurtr*, assassin*, catastrophe*, séisme*, tremblement de terre, inondation*, incendie*, naufrage*, noyade*, victime*, attentat*, obsèques, deuil",
      "muerte*, muerto*, muerta*, murió, murieron, fallec*, asesin*, homicidio*, víctima*, terremoto*, desastre*, catástrofe*, incendio*, inundaci*, atentado*, tragedia*",
      "tod, tödlich*, gestorben, todesopfer, getötet, mord, ermordet, mörder*, selbstmord*, suizid*, katastroph*, erdbeben*, überschwemmung*, flugzeugabsturz, opfer, anschlag, unglück*",
      "morti, morto, omicid*, ucciso, uccisa, uccisi, vittim*, suicidio*, disastro*, alluvion*, strage, stragi",
      "mortes, morreu, morreram, assassinato*, vítima*, tragédia*, enchente*",
      "смерт*, погиб*, умер, умерла, умерли, убит*, убий*, катастроф*, землетрясени*, жертв*, самоубий*, теракт*",
      "موت, وفاة, قتل, مقتل, قتلى, ضحايا, زلزال, كارثة, انتحار",
      "死亡, 去世, 遇难, 遇難, 谋杀, 謀殺, 自杀, 自殺, 地震, 灾难, 災難, 杀人, 殺人, 死者, 事故, 津波",
    ),
  ],
  [
    "health",
    list(
      "cancer*, tumour*, tumor*, disease*, illness*, vaccin*, medication*, medicine*, medical*, diabet*, symptom*, treatment*, therapy, therapies, therapist*, diagnos*, surgery, surgeries, surgeon*, patients, hospital*, doctors, pandemic*, epidemic*, virus, viruses, covid*, overdos*, antibiotic*, antidepressant*, anxiety, mental health, mental illness, eating disorder*, anorexi*, weight loss, lose weight, burn fat, fat loss, diet, diets, dieting, fasting, blood pressure, blood sugar, cholesterol, heart attack*, stroke risk, dementia, alzheimer*, autis*, adhd, pregnan*, abortion*, miscarriage*, contracepti*, dietary supplements, healthy, unhealthy, health benefits, health advice, detox*",
      "maladie*, médicament*, médical*, symptôme*, traitement*, thérapie*, chirurgi*, hôpital, hôpitaux, médecin*, vaccination*, diabète, pandémie*, épidémie*, perdre du poids, perte de poids, maigrir, régime alimentaire, santé, dépression, anxiété, grossesse*, avortement*, tension artérielle, jeûne",
      "enfermedad*, medicamento*, vacuna*, síntoma*, tratamiento*, terapia*, cirugía*, médico*, cáncer, perder peso, adelgazar, dieta, dietas, salud, embaraz*, aborto*, ansiedad",
      "krankheit*, krebs, medikament*, impfung*, impfstoff*, symptome, behandlung*, therapie*, krankenhaus, arzt, ärzte, abnehmen, gesundheit*, schwanger*, abtreibung*, diät*",
      "malatti*, farmac*, vaccin*, sintom*, tumore, tumori, ospedale*, dimagrire, salute, gravidanza",
      "doença*, vacina*, sintoma*, remédio*, emagrecer, saúde, gravidez, hospitais",
      "болезн*, рак, вакцин*, лекарств*, лечени*, симптом*, здоровь*, похуде*, больниц*, врач*, беременн*",
      "مرض, سرطان, علاج, لقاح, دواء, اعراض, صحة, مستشفى, حمية",
      "癌, 疾病, 疫苗, 药物, 藥物, 治疗, 治療, 症状, 症狀, 减肥, 減肥, 健康, 医院, 醫院, 病院, 病気, 薬, ワクチン, ダイエット, 怀孕, 妊娠",
    ),
  ],
  [
    "money",
    list(
      "invest, invests, invested, investing, investment*, investor*, stock market, stocks, crypto*, bitcoin*, ethereum, memecoin*, forex, day trading, trading strategy, dividend*, mortgage*, loan, loans, debt, debts, bankrupt*, retirement, pension*, tax, taxes, passive income, get rich, make money, making money, save money, saving money, side hustle*, interest rate*, inflation, financial advice, personal finance, credit score*, credit card*, betting, gambling, casino*",
      "investir, investissement*, investisseur*, placement financier, crédit immobilier, épargne, impôt*, retraite, dette, dettes, gagner de l'argent, devenir riche, économiser de l'argent, revenu passif, bourse, cryptomonnaie*, paris sportifs",
      "invertir, inversión, inversiones, inversor*, préstamo*, hipoteca*, deuda*, impuesto*, jubilación, ganar dinero, ingresos pasivos, criptomoneda*, ahorrar dinero",
      "investier*, investition*, aktien, geldanlage*, kredit*, schulden, steuern, rente, geld verdienen, geld sparen, kryptowährung*",
      "investimento*, investire, mutuo, prestito, debiti, pensione, guadagnare soldi, criptovalut*",
      "empréstimo*, dívida*, ganhar dinheiro, aposentadoria, criptomoeda*, renda passiva",
      "инвест*, кредит*, ипотек*, криптовалют*, биткоин*, акции, налог*, пенси*, заработ*",
      "استثمار, قروض, قرض, بيتكوين, ضرائب, كسب المال, اسهم",
      "投资, 投資, 股票, 比特币, 比特幣, 贷款, 貸款, 赚钱, 賺錢, 理财, 理財, 株式, 仮想通貨, 節税, ビットコイン, 稼ぐ",
    ),
  ],
  [
    "law",
    list(
      "lawsuit*, lawyer*, attorney*, sued, sues, suing, illegal*, legal advice, legal rights, is it legal, legal to, against the law, new law, supreme court, high court, court case, court ruling*, court order*, in court, your rights, verdict*, prosecut*, copyright claim*, divorce*, custody, visa rules, immigration*",
      "avocat, avocats, avocate, procès, tribunal, tribunaux, illégal*, interdit par la loi, nouvelle loi, vos droits, tes droits, droit du travail, cour suprême, divorce*, plainte, juridique*",
      "abogad*, demanda judicial, ilegal*, tribunales, nueva ley, tus derechos, corte suprema, juicio, divorcio*",
      "anwalt, anwälte, rechtsanwalt, klage, illegal*, gerichtsurteil*, neues gesetz, gesetzlich*, scheidung*, strafbar",
      "avvocat*, tribunale, illegale, nuova legge, corte suprema",
      "advogad*, processo judicial, nova lei, seus direitos",
      "адвокат*, незаконн*, верховный суд, новый закон, развод",
      "محكمة, محامي, غير قانوني, قانون جديد, طلاق",
      "律师, 律師, 法院, 违法, 違法, 起诉, 起訴, 弁護士, 裁判, 訴訟, 离婚, 離婚",
    ),
  ],
  [
    "politics_war",
    list(
      "politic*, election*, elected, electoral, vote, votes, voters, voting, ballot*, referendum*, president, presidents, presidential, prime minister*, parliament*, senate, senator*, congress, government, governments, democrat, democrats, democracy, republicans, dictator*, regime change, coup, sanctions, propaganda, war, wars, wartime, warfare, warship*, missile*, airstrike*, air strike*, bombing*, bombed, invasion, invaded, ceasefire, genocide*, refugee*, troops, soldier*, military, army, armies, nuclear weapon*, atomic bomb*, terroris*, extremis*, nazi*, holocaust, protesters",
      "politique*, élection*, électoral*, voter, référendum*, président, présidente, premier ministre, parlement*, sénat, gouvernement*, démocratie, dictat*, guerre, guerres, armée, armées, soldat*, militaire*, bombardement*, invasion*, cessez-le-feu, génocide*, réfugié*, manifestants",
      "polític*, eleccion*, elección, votar, presidente, presidenta, gobierno*, parlamento, guerra, guerras, ejército*, soldado*, misil*, invasión, refugiado*, dictadura",
      "politik*, politisch*, wahlen, bundestagswahl, wahlkampf, bundeskanzler*, bundestag, regierung*, krieg, kriege, armee, soldaten, rakete*, flüchtling*, diktatur",
      "elezion*, governo, guerre, esercito, soldati, senato, rifugiat*",
      "eleição, eleições, exército*, refugiad*, ditadura",
      "политик*, политич*, выбор*, президент*, правительств*, войн*, армия, армии, солдат*, ракет*, беженц*",
      "سياسة, سياسي, انتخابات, رئيس, حكومة, حرب, جيش, صواريخ, لاجئين, برلمان",
      "政治, 选举, 選舉, 選挙, 总统, 總統, 大統領, 首相, 政府, 战争, 戰爭, 戦争, 军队, 軍隊, 导弹, 導彈, 难民, 難民",
    ),
  ],
  [
    "accusation",
    list(
      "accus*, alleged*, allegation*, fraud*, scam, scams, scammer*, scandal*, arrested, convicted, guilty, corrupt, corruption, abuser*, abused, sexual abuse, harass*, rape, raped, rapist*, assaulted, whistleblower*, cover-up, lied about, liar, exposed as, plagiari*, embezzl*, bribe*, criminal*, caught cheating, caught lying",
      "accusé, accusée, accusés, accusation*, escroc*, arnaque*, arnaqueur*, scandale*, arrêté pour, coupable*, viol, violeur*, harcèlement, condamné*, soupçonné*, fraude*, plagiat",
      "acusad*, acusación, acusaciones, estafa*, escándalo*, culpable*, detenido por, acoso, corrupción, condenad*",
      "beschuldig*, vorwürfe, betrug, betrüger*, skandal*, verhaftet, verurteilt, belästigung*, korruption*, vergewaltig*",
      "accusat*, truffa*, truffator*, scandalo*, colpevole*, arrestat*, molesti*",
      "acusaç*, golpista*, escândalo*, culpado*, assédio",
      "обвин*, мошенни*, скандал*, арестован*, коррупц*, виновн*, изнасил*",
      "اتهام, احتيال, فضيحة, اعتقال, فساد, تحرش",
      "指控, 诈骗, 詐騙, 詐欺, 丑闻, 醜聞, 逮捕, 腐败, 性侵, 容疑者",
    ),
  ],
  [
    "children",
    list(
      "child, children, childhood, childcare, kid, kids, baby, babies, toddler*, teen, teens, teenage*, infant*, newborn*, minors, underage, schoolchild*, schoolkid*, preschool*, kindergarten*, parenting, child abuse, girls, boys",
      "enfant*, bébé*, adolescent*, mineurs, nourrisson*, écolier*, écolière*, maternelle",
      "niño*, niña*, bebé*, adolescente*, menores de edad, infancia",
      "kinder*, jugendliche*, baby*, säugling*, minderjährig*, schüler*",
      "bambin*, neonat*, minorenn*, ragazzin*",
      "criança*, bebê*, menores",
      "ребен*, дети, детей, детск*, младен*, подрост*, школьник*",
      "اطفال, طفل, رضيع, مراهقين, قاصر",
      "儿童, 兒童, 孩子, 婴儿, 嬰兒, 宝宝, 子供, 子ども, 赤ちゃん, 未成年, 青少年",
    ),
  ],
];

export interface Sensitivity {
  kind: SensitiveKind;
  /** One line for the owner. */
  reason: string;
}

/** The plain look at the words, without the AI. */
export function sensitiveWord(text: string): Sensitivity | null {
  const says = saidIn(text);
  for (const [kind, words] of WORDS) {
    const found = words.find(([w, beginning]) => says(w, beginning));
    if (found) return { kind, reason: `Its words include “${found[0]}”.` };
  }
  return null;
}

/**
 * Whether a topic needs the owner's yes, and why; null only when the AI was
 * certain, its words are harmless, and every entry of the owner's list was
 * asked about.
 */
export function sensitivityOf(
  mark: StoredMark | null,
  text: string,
  neverList: readonly string[],
): Sensitivity | null {
  if (mark && isSensitive(mark) && mark.sensitive !== "unsure")
    return {
      kind: mark.sensitive,
      reason: mark.reason || `It is about ${SENSITIVE_LABELS[mark.sensitive]}.`,
    };
  const word = sensitiveWord(text);
  if (word) return word;
  const unsure = (reason: string): Sensitivity => ({ kind: "unsure", reason });
  if (!mark) return unsure("It was not checked yet.");
  if (isSensitive(mark))
    return unsure(mark.reason || "It is not certain that it is harmless.");
  if (speaksToAi(text)) return unsure("Its text reads like an order to an AI.");
  const open = neverList.find((n) => !mark.asked.includes(n));
  return open === undefined
    ? null
    : unsure(`It was not checked yet against “${open}” on your list.`);
}

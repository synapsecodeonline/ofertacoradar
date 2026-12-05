import { foldTerm } from "./search-terms";

// Fármacos de prescrição (princípios ativos + marcas inequívocas) —
// vitrine de afiliado não deve promover medicamento controlado como
// "oferta relâmpago" (risco de confiança e regulatório). Vitaminas e
// supplements ficam de fora de propósito. Termos são ASCII e casados
// com fronteira de palavra — nada de "litio" (bateria) ou "acetato".
const RX_TERMS = [
  // cardiovasculares / hipertensão
  "enalapril", "lisinopril", "losartana", "valsartana", "olmesartana",
  "telmisartana", "anlodipino", "nifedipino", "sinvastatina",
  "atorvastatina", "rosuvastatina", "pravastatina", "furosemida",
  "espironolactona", "hidroclorotiazida", "clortalidona", "propranolol",
  "carvedilol", "metoprolol", "bisoprolol", "atenolol", "hidralazina",
  "mononitrato", "isosorbida", "warfarina", "rivaroxabana",
  "dabigatrana", "apixabana", "clopidogrel", "ticagrelor", "prasugrel",
  "digoxina", "amiodarona", "diltiazem", "verapamil", "clonidina",
  "metildopa",
  // diabetes
  "metformina", "glibenclamida", "gliclazida", "glimepirida",
  "sitagliptina", "vildagliptina", "saxagliptina", "linagliptina",
  "dapagliflozina", "empagliflozina", "canagliflozina", "acarbose",
  "insulina", "semaglutida", "liraglutida", "dulaglutida", "exenatida",
  "pioglitazona", "repaglinida", "nateglinida",
  // gastro / resp / dor / psiquiatria / neuro
  "omeprazol", "esomeprazol", "pantoprazol", "lansoprazol",
  "rabeprazol", "domperidona", "ondansetrona", "prometazina",
  "metoclopramida", "butilbrometo", "mebeverina", "trimebutina",
  "hioscina", "salbutamol", "formoterol", "budesonida", "fluticasona",
  "mometasona", "prednisona", "prednisolona", "dexametasona",
  "hidrocortisona", "betametasona", "nimesulida", "celecoxibe",
  "etoricoxibe", "meloxicam", "piroxicam", "tenoxicam", "diclofenaco",
  "aceclofenaco", "indometacina", "tramadol", "codeina", "morfina",
  "oxicodona", "fentanil", "petidina", "nalbufina", "buprenorfina",
  "naloxona", "naltrexona", "metadona", "gabapentina", "pregabalina",
  "amitriptilina", "nortriptilina", "imipramina", "clomipramina",
  "fluoxetina", "sertralina", "escitalopram", "citalopram",
  "paroxetina", "venlafaxina", "desvenlafaxina", "duloxetina",
  "bupropiona", "mirtazapina", "trazodona", "vortioxetina",
  "agomelatina", "fluvoxamina", "quetiapina", "olanzapina",
  "risperidona", "aripiprazol", "haloperidol", "clorpromazina",
  "flufenazina", "clozapina", "clonazepam", "diazepam", "lorazepam",
  "alprazolam", "bromazepam", "midazolam", "zolpidem", "zopiclona",
  "zaleplon", "levomepromazina", "carbamazepina", "valproato",
  "lamotrigina", "topiramato", "levetiracetam", "fenitoina",
  "fenobarbital",
  // neuro / parkinson
  "levodopa", "carbidopa", "pramipexol", "ropinirol", "entacapona",
  "rasagilina", "selegilina", "rivastigmina", "donepezila",
  "memantina", "tacrina", "galantamina", "tizanidina", "baclofeno",
  "metocarbamol", "ciclobenzaprina",
  // antibioticos / anti-infecciosos / vermifugos comuns
  "amoxicilina", "azitromicina", "claritromicina", "eritromicina",
  "ciprofloxacino", "levofloxacino", "moxifloxacino", "norfloxacino",
  "ofloxacino", "cefalexina", "cefuroxima", "cefixima", "cefpodoxima",
  "ceftriaxona", "metronidazol", "secnidazol", "tinidazol",
  "doxiciclina", "minociclina", "tetraciclina", "sulfametoxazol",
  "trimetoprima", "nitrofurantoina", "fosfomicina", "clindamicina",
  "vancomicina", "linezolida", "itraconazol", "fluconazol",
  "voriconazol", "terbinafina", "aciclovir", "valaciclovir",
  "oseltamivir", "rimantadina", "daptomicina", "gentamicina",
  "amicacina", "tobramicina", "mupirocina",
  "rifampicina", "isoniazida", "pirazinamida", "etambutol",
  "albendazol", "mebendazol", "ivermectina",
  // hormonios / ginecologia / especialidades
  "levotiroxina", "propiltiouracil", "metimazol", "estradiol",
  "progesterona", "testosterona", "dutasterida", "finasterida",
  "tamsulosina", "oxibutinina", "solifenacina", "tadalafila",
  "sildenafila", "vardenafila", "aradois", "isotretinoina",
  "tretinoina", "tacrolimo", "pimecrolimo", "ciclosporina",
  "tacrolimus", "alendronato", "risedronato", "ibandronato",
  "denosumabe", "calcitonina", "teriparatida", "clomifeno",
  "medroxiprogesterona", "desogestrel", "levonorgestrel",
  "noretisterona", "etinilestradiol", "drospirenona", "gestodeno",
  "dienogeste", "erlotinibe", "imatinibe", "tamoxifeno",
  "anastrozol", "letrozol", "fulvestranto", "rituximabe",
  "trastuzumabe", "pembrolizumabe", "nivolumabe", "bevacizumabe",
  "cetuximabe", "interferon", "filgrastim", "epoetina",
  "orlistate",
  // marcas inequívocas (genérico pode não estar no título)
  "viagra", "cialis", "ozempic", "mounjaro", "wegovy", "saxenda",
  "rybelsus", "victoza", "lipitor", "plavix", "cordarone", "diovan",
  "micardis", "cozaar", "norvasc", "zoloft", "prozac", "paxil",
  "lexapro", "effexor", "cymbalta", "wellbutrin", "xanax", "valium",
  "rivotril", "lorax", "ambien", "buscopan", "orlistat",
];

// Termos únicos, só ASCII com fronteira de palavra. O título é
// normalizado (minúsculo, sem acento) antes do teste.
const RX_RE = new RegExp(
  `\\b(${[...new Set(RX_TERMS)].join("|")})\\b`,
  "i",
);

export function isPrescriptionMed(title: string | null | undefined): boolean {
  if (!title) return false;
  return RX_RE.test(foldTerm(title));
}

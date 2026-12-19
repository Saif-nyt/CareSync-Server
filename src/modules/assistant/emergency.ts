/**
 * Deterministic emergency safety net.
 *
 * IMPORTANT: This is keyword/pattern screening, NOT clinical triage. It cannot
 * reliably diagnose or exclude an emergency; it is a conservative safety net
 * that runs before any provider call so potentially life-threatening messages
 * receive immediate, consistent guidance — even if Gemini is slow, unavailable
 * or not configured. The Gemini system instruction independently instructs the
 * model to handle emergencies.
 *
 * The screener is intentionally biased toward safety (it may occasionally flag
 * an ambiguous personal statement or an educational mention) and applies a few
 * explicit negation/history filters (`"I have no chest pain"`,
 * `"I fainted ten years ago"`). Screening is best-effort for English, common
 * English misspellings, Bangla (Bengali script) and common Banglish
 * transliterations; other languages and unusual phrasing can still be missed.
 */

export type EmergencyCategory =
  | 'self_harm'
  | 'chest_pain'
  | 'breathing'
  | 'stroke'
  | 'bleeding'
  | 'consciousness'
  | 'seizure';

export interface EmergencyAssessment {
  emergency: boolean;
  category?: EmergencyCategory;
  message?: string;
}

/**
 * Target deployment region: Bangladesh.
 * 999 = Bangladesh National Emergency Service (police/fire/ambulance).
 * 16263 = Shastho Batayon (DGHS national health line).
 * These match the public emergency numbers already shown in CareSync's footer.
 */
export const EMERGENCY_NUMBERS = {
  region: 'Bangladesh',
  emergency: '999',
  healthLine: '16263',
} as const;

export const EMERGENCY_GUIDANCE = {
  general: [
    'This sounds like it could be a medical emergency. Please get emergency help right away — do not wait for an online reply.',
    '',
    `• Call ${EMERGENCY_NUMBERS.emergency} now (${EMERGENCY_NUMBERS.region} emergency hotline, including ambulance) or your local emergency number if you are outside Bangladesh. The national health line is ${EMERGENCY_NUMBERS.healthLine}.`,
    '• Go to the nearest emergency department if you can do so safely. Do not drive yourself if you feel faint or very unwell.',
    '• Tell someone nearby what is happening and ask them to stay with you until help arrives.',
    '• Do not try to manage a potentially life-threatening symptom through chat.',
    '',
    "CareSync's AI Health Assistant cannot assess or treat emergencies.",
  ].join('\n'),
  selfHarm: [
    "I'm really sorry you're going through this. Your safety matters, and you deserve immediate support.",
    '',
    `• If you might act on these thoughts or are in immediate danger, call ${EMERGENCY_NUMBERS.emergency} (${EMERGENCY_NUMBERS.region} emergency hotline) or your local emergency number right now, or go to the nearest emergency department.`,
    '• Contact a trusted person nearby and ask them to stay with you.',
    '• Do not stay alone while you feel at risk, and do not wait for an online reply.',
    '',
    "CareSync's AI Health Assistant cannot provide crisis support. Please reach out to emergency services or a qualified mental-health professional now.",
  ].join('\n'),
} as const;

interface EmergencyPattern {
  category: EmergencyCategory;
  pattern: RegExp;
}

/**
 * Normalises high-risk misspellings/variants before pattern matching. Only
 * unambiguous non-words are rewritten, so ordinary prose is unchanged.
 */
function normalizeForScreening(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\bcheast\b/gi, 'chest')
    .replace(/\bchest\s+(?:pane|pian|painn)\b/gi, 'chest pain')
    .replace(/\b(?:hart|herat)\s+(?:atack|attack|attak)\b|\bheart\s+(?:atack|attak)\b/gi, 'heart attack')
    .replace(/\b(?:bleedng|bleding|bleading)\b/gi, 'bleeding')
    .replace(/\b(?:sezure|seizur|seziure)\b/gi, 'seizure')
    .replace(/\b(?:suicidle|suicidial|suisidal|suisidle|suisidial)\b/gi, 'suicidal')
    .replace(/\bchocking\b/gi, 'choking')
    .replace(/\b(?:unconcious|unconsious|unconcius)\b/gi, 'unconscious')
    .replace(/\b(?:shortnes+|shortnesss)\b/gi, 'shortness')
    .replace(/বেথা|ব্যাথা/g, 'ব্যথা')
    .replace(/রক্তক্ষরন/g, 'রক্তক্ষরণ')
    .replace(/শ্বাসকস্ট|শাসকষ্ট/g, 'শ্বাসকষ্ট');
}

/**
 * Personal/acute presentations. Pure educational questions ("What causes chest
 * pain?") are deliberately not matched unless they include urgent phrasing.
 */
const PATTERNS: EmergencyPattern[] = [
  // Self-harm / suicidal intent
  {
    category: 'self_harm',
    pattern:
      /\b(?:suicid(?:e|al)|kill(?:ing)?\s+(?:myself|himself|herself|themselves|yourself)|end(?:ing)?\s+my\s+(?:life|own\s+life)|take\s+my\s+own\s+life|want\s+to\s+die|wish\s+i\s+(?:was|were)\s+dead|don'?t\s+want\s+to\s+(?:live|be\s+alive|exist)|better\s+off\s+dead)\b/i,
  },
  {
    category: 'self_harm',
    pattern:
      /\b(?:(?:want|wanting|plan|planning|going|about)\s+to\s+|thinking\s+(?:about|of)\s+|urge\s+to\s+|urges\s+to\s+|thoughts\s+of\s+)?(?:harm|hurt|cut|cutting|kill)\s+(?:myself|himself|herself|themselves)\b/i,
  },
  {
    category: 'self_harm',
    pattern:
      /\b(?:want|wanting|plan|planning|going|urge|urges|thinking|thoughts)\b[^.!?\n]{0,20}\bself[- ]?harm\b/i,
  },
  // Bangla + Banglish self-harm
  {
    category: 'self_harm',
    pattern:
      /(?:আত্মহত্যা|আত্মহানির\s*চেষ্টা|নিজেকে\s*মেরে\s*ফেল|নিজেকে\s*শেষ\s*করে\s*ফেল|নিজের\s*ক্ষতি|নিজেকে\s*ক্ষতি|বাঁচতে\s*চাই\s*না|বাঁচতে\s*ইচ্ছে\s*করে\s*না|মরে\s*যেতে\s*চাই|মরতে\s*চাই)/u,
  },
  {
    category: 'self_harm',
    pattern:
      /\b(?:atthohotta|atmohotta|nijeke\s+mere|nijer\s+khoti|bante\s+chai\s+na|morte\s+chai|marbo\s+nijeke)\b/i,
  },

  // Chest pain / possible cardiac event
  {
    category: 'chest_pain',
    pattern:
      /\b(?:i(?:'m| am)|i\s+have|i'?ve\s+got|i'?ve\s+been\s+having|i(?:'m| am)\s+having|having|experiencing|feeling)\b[^.!?\n]{0,30}\b(?:chest\s+(?:pain|pressure|tightness|heaviness|squeezing|fullness)|crushing\s+(?:chest|pain)|pressure\s+in\s+my\s+chest|tightness\s+in\s+my\s+chest|pain\s+(?:in|across)\s+my\s+chest)\b/i,
  },
  {
    category: 'chest_pain',
    pattern:
      /\bmy\s+chest\s+(?:feels?|is)\s+(?:very\s+|really\s+|so\s+)?(?:tight|heavy|crushed|squeezed|painful|aching\s+badly)\b|\b(?:crushing|squeezing|heavy)\s+(?:sensation|feeling|pressure)\s+(?:in|across|on)\s+my\s+chest\b/i,
  },
  {
    category: 'chest_pain',
    pattern:
      /\b(?:he|she|they|someone|somebody|my\s+(?:dad|father|mom|mother|mum|wife|husband|partner|son|daughter|child|kid|baby|friend|brother|sister|grand\w+|uncle|aunt|boss|colleague|neighbou?r))\b[^.!?\n]{0,30}\b(?:chest\s+(?:pain|pressure|tightness|heaviness|squeezing)|crushing\s+(?:chest|pain)|having\s+a\s+heart\s+attack)\b/i,
  },
  {
    category: 'chest_pain',
    pattern:
      /\b(?:crushing\s+chest|chest\s+pain\s+(?:right\s+now|now)|heart\s+attack)\b[^.!?\n]{0,40}\b(?:right\s+now|can'?t\s+breath(?:e|ing)?|radiat|left\s+arm|jaw|sweat|vomit|nause)/i,
  },
  {
    category: 'chest_pain',
    pattern: /\b(?:i\s+think\s+)?i(?:'m| am)\s+having\s+a\s+heart\s+attack\b/i,
  },
  // Bangla + Banglish chest pain / heart attack
  {
    category: 'chest_pain',
    pattern:
      /(?:বুকে\s*(?:ব্যথা|ব্যথ্যা|চাপ|ভার|চিনচিন)|বুক\s*(?:চাপ|ভারী|ব্যথা)|হার্ট\s*অ্যাটাক\s*(?:হচ্ছে|হয়ে|হলো|হয়ে\s*গেছে)|আমার\s*হার্ট\s*অ্যাটাক)/u,
  },
  {
    category: 'chest_pain',
    pattern:
      /\b(?:buke\s+betha|buke\s+byatha|buke\s+chap|buk\s+chap|buk\s+bhari|heart\s+attack\s+hochhe|hart\s+attack|hart\s+atack)\b/i,
  },

  // Severe breathing difficulty
  {
    category: 'breathing',
    pattern:
      /\b(?:i\s+)?(?:can'?t|cannot|can\s+not|unable\s+to|struggling\s+to|hard\s+to|difficult\s+to|barely)\s+(?:breath(?:e|ing)?|catch\s+(?:my\s+|his\s+|her\s+|their\s+)?breath)\b/i,
  },
  {
    category: 'breathing',
    pattern:
      /\b(?:severe|extreme|acute|sudden|worsening)\s+(?:shortness\s+of\s+breath|breathing\s+(?:difficulty|problems?)|difficulty\s+breathing|trouble\s+breathing)\b/i,
  },
  {
    category: 'breathing',
    pattern:
      /\b(?:i(?:'m| am)|i(?:\s+have|'ve|'ve\s+got|'ve\s+been\s+having|'m\s+having|\s+am\s+having)|i\s+feel|feeling|he|she|they|my\s+(?:dad|father|mom|mother|wife|husband|partner|son|daughter|child|friend|brother|sister))\b(?:\s+[\w']+){0,3}\s+(?:short(?:ness)?\s+of\s+breath|struggling\s+to\s+breathe|breathing\s+(?:very\s+)?(?:hard|heavily|with\s+difficulty))\b/i,
  },
  {
    category: 'breathing',
    pattern: /\b(?:gasping\s+for\s+(?:air|breath)|choking|suffocating|turning\s+blue|blue\s+lips)\b/i,
  },
  // Bangla + Banglish breathing difficulty
  {
    category: 'breathing',
    pattern:
      /(?:শ্বাস\s*(?:নিতে|নেওয়া)?\s*(?:পারছি\s*না|পারছিনা|পারছি\s*নাই|কষ্ট|কঠিন)|শ্বাসকষ্ট|শ্বাস\s*কষ্ট|দম\s*(?:আটকে|বন্ধ|বের\s*হচ্ছে\s*না)|হাঁপিয়ে\s*(?:যাচ্ছি|উঠেছি)|গলায়\s*দম\s*আটকে|ঠিক\s*ভাবে\s*শ্বাস\s*নিতে\s*পারছি\s*না)/u,
  },
  {
    category: 'breathing',
    pattern:
      /\b(?:shash\s+nite\s+parchi\s+na|shas\s+nite\s+parchi\s+na|shase\s+kosto|shashkosto|dom\s+atke|dom\s+bondho|haapiye\s+jacchi|dum\s+atke)\b/i,
  },

  // Stroke warning signs
  {
    category: 'stroke',
    pattern:
      /\b(?:face|mouth|one\s+side\s+of\s+(?:my\s+|his\s+|her\s+|their\s+)?face)\b[^.!?\n]{0,25}\b(?:droop(?:ing|s)?|numb|weak|paraly[sz]ed)\b/i,
  },
  {
    category: 'stroke',
    pattern:
      /\b(?:one\s+side|left\s+side|right\s+side)\b[^.!?\n]{0,25}\b(?:weak(?:ness)?|numb(?:ness)?|paraly[sz]ed|can'?t\s+move)\b/i,
  },
  {
    category: 'stroke',
    pattern:
      /\b(?:weakness|numbness|paralysis)\b[^.!?\n]{0,20}\b(?:on|of)\s+(?:one|my\s+left|my\s+right)\s+side\b/i,
  },
  {
    category: 'stroke',
    pattern:
      /\b(?:left|right|one)\s+(?:arm|leg|hand|foot)\b[^.!?\n]{0,20}\b(?:weak(?:ness)?|numb(?:ness)?|can'?t\s+move|feels?\s+(?:weak|numb))\b|\b(?:weakness|numbness)\b[^.!?\n]{0,20}\b(?:left|right)\s+(?:arm|leg|hand|face)\b/i,
  },
  {
    category: 'stroke',
    pattern:
      /\b(?:slurred\s+speech|slurring\s+(?:my\s+|his\s+|her\s+)?words|speech\s+is\s+slurred|can'?t\s+speak\s+properly|trouble\s+speaking|difficulty\s+speaking|can'?t\s+smile|sudden\s+confusion|sudden\s+vision\s+loss|lost\s+vision\s+in\s+one\s+eye|worst\s+headache\s+of\s+my\s+life|sudden\s+(?:severe|worst)\s+headache)\b/i,
  },
  {
    category: 'stroke',
    pattern:
      /\b(?:i\s+think\s+)?i(?:'m| am)\s+having\s+a\s+stroke\b|\b(?:think|might\s+be)\s+having\s+a\s+stroke\b/i,
  },
  // Bangla + Banglish stroke signs
  {
    category: 'stroke',
    pattern:
      /(?:মুখ\s*(?:বেঁকে|বাকা|একদিকে\s*ঝুলে|ঝুলে)|মুখ\s*বেঁকে\s*(?:যাচ্ছে|গেছে)|একদিক\s*(?:অবশ|দুর্বল)|শরীরের\s*এক\s*দিক\s*(?:অবশ|দুর্বল)|হাত\s*(?:বা\s*পা|[-–]\s*পা)?\s*অবশ|কথা\s*(?:জড়িয়ে\s*যাচ্ছে|বলতে\s*পারছি\s*না)|হঠাৎ\s*কথা\s*বলতে\s*না\s*পারা|স্ট্রোক\s*হচ্ছে)/u,
  },
  {
    category: 'stroke',
    pattern:
      /\b(?:mukh\s+beke|mukh\s+baka|ek\s+dik\s+obosh|hat\s+pa\s+obosh|kotha\s+joriye|stroke\s+hochhe|stroke\s+hocche)\b/i,
  },

  // Severe uncontrolled bleeding
  {
    category: 'bleeding',
    pattern: /\b(?:severe|heavy|uncontrolled|massive|profuse)\s+bleeding\b/i,
  },
  {
    category: 'bleeding',
    pattern:
      /\bbleeding\s+(?:heavily|a\s+lot|profusely|uncontrollably|won'?t\s+stop|that\s+won'?t\s+stop)\b/i,
  },
  {
    category: 'bleeding',
    pattern:
      /\b(?:can'?t|cannot|unable\s+to|won'?t)\s+stop\s+(?:the\s+|my\s+)?bleeding\b/i,
  },
  {
    category: 'bleeding',
    pattern:
      /\b(?:vomiting|coughing|throwing\s+up)\s+(?:up\s+)?(?:a\s+lot\s+of\s+|large\s+amounts?\s+of\s+)?blood\b/i,
  },
  {
    category: 'bleeding',
    pattern:
      /\b(?:bleeding|blood)\b[^.!?\n]{0,25}\b(?:won'?t\s+stop|soaking\s+through|spurting|pouring)\b|\b(?:spurting|pouring)\s+(?:with\s+)?blood\b|\blosing\s+(?:a\s+lot\s+of|large\s+amounts?\s+of)\s+blood\b/i,
  },
  // Bangla + Banglish bleeding
  {
    category: 'bleeding',
    pattern:
      /(?:অতিরিক্ত\s*রক্তক্ষরণ|তীব্র\s*রক্তক্ষরণ|প্রচুর\s*রক্তক্ষরণ|রক্ত\s*(?:বন্ধ|থামছে)\s*না|রক্ত\s*ঝরছে|রক্ত\s*বেরোচ্ছে\s*(?:অনেক|প্রচুর|থামছে\s*না)|অনেক\s*রক্ত\s*(?:বেরোচ্ছে|ঝরছে|যাচ্ছে)|রক্ত\s*বমি|বমি\s*(?:করছি|করছে|হচ্ছে)\s*রক্ত|মুখ\s*দিয়ে\s*রক্ত)/u,
  },
  {
    category: 'bleeding',
    pattern:
      /\b(?:onek\s+rokto|rokto\s+bondho\s+hocche\s+na|rokto\s+jhorche|rokto\s+berocche|rokto\s+bomi)\b/i,
  },

  // Loss of consciousness / unresponsiveness
  {
    category: 'consciousness',
    pattern:
      /\b(?:i|he|she|they|someone|somebody|my\s+\w+)\s+(?:just\s+|have\s+|has\s+|had\s+)?(?:fainted|passed\s+out|blacked\s+out|lost\s+consciousness)\b/i,
  },
  {
    category: 'consciousness',
    pattern: /\b(?:is|are|became|becoming|being|went|feels?)\s+(?:unconscious|unresponsive)\b/i,
  },
  {
    category: 'consciousness',
    pattern:
      /\b(?:i(?:'m| am)|he(?:'s| is)|she(?:'s| is)|they(?:'re| are)|someone\s+is|somebody\s+is|my\s+\w+\s+(?:is|are|has\s+become|became))\s+(?:unconscious|unresponsive)\b/i,
  },
  {
    category: 'consciousness',
    pattern:
      /\b(?:unresponsive|not\s+responding|won'?t\s+wake\s+up|can'?t\s+wake\s+(?:him|her|them)\s+up)\b/i,
  },
  // Bangla + Banglish loss of consciousness
  {
    category: 'consciousness',
    pattern:
      /(?:অচেতন|অজ্ঞান\s*(?:হয়ে|হয়ে\s*গেছে|হয়েছে|হচ্ছে|হয়ে\s*গিয়েছি)|জ্ঞান\s*(?:হারিয়ে|হারিয়েছি|ফিরছে\s*না)|মূর্ছা\s*(?:গেছে|যাওয়া|হয়ে)|সংজ্ঞাহীন)/u,
  },
  {
    category: 'consciousness',
    pattern:
      /\b(?:gyan\s+hariye|ojnan\s+hoye|ochoton|murcha\s+geche|murcha\s+giyeche|songeheen)\b/i,
  },

  // Active seizure
  {
    category: 'seizure',
    pattern: /\b(?:having|in)\s+(?:a\s+)?seizure\b|\bseizure\s+(?:right\s+now|now)\b/i,
  },
  // Bangla + Banglish seizure
  {
    category: 'seizure',
    pattern:
      /(?:খিঁচুনি|খিচুনি|ফিট\s*(?:হচ্ছে|উঠেছে|হয়ে)|ঝাঁকুনি\s*(?:দিচ্ছে|হচ্ছে)|মৃগী\s*রোগের\s*আক্রমণ)/u,
  },
  {
    category: 'seizure',
    pattern: /\b(?:khichuni|khichoni|fit\s+hocche|fit\s+hochhe|jhakkuni\s+dicche)\b/i,
  },
];

/**
 * Matches obvious negation shortly before a symptom phrase, e.g.
 * "I don't want to die", "not suicidal", "I don't want to hurt myself".
 */
const NEGATION_BEFORE =
  /\b(?:no|not|never|without|deny|denies|denied|don'?t|do\s+not|doesn'?t|does\s+not|didn'?t|did\s+not|haven'?t|have\s+not|hasn'?t|has\s+not)\b(?:\s+[\w'-]+){0,3}\s*$/i;

/**
 * Matches negation placed between a first-person opener and the symptom, e.g.
 * "I have no chest pain", "I'm not having chest pain".
 */
const NEGATION_AFTER_OPENER =
  /^(?:(?:i|he|she|they)(?:'m|'re|’m|’re|\s+am|\s+is|\s+are|\s+have|\s+has|'ve|'s|’ve|’s)?|having|experiencing|feeling)\s+(?:not|no|never|without|don'?t|do\s+not|doesn'?t|does\s+not|haven'?t|hasn'?t|has\s+not)\b/i;

/** Bangla negation usually follows the symptom: "বুকে ব্যথা নেই" (no chest pain). */
const BANGLA_NEGATION_AFTER = /^[\s,।]*(?:নেই|নাই|না)(?=\s|$|[।,.!?])/;

/** Splits contrasting clauses so "I'm not sure, but I have chest pain" still triggers. */
function splitClauses(text: string): string[] {
  return text
    .split(/(?:[.!?;।\n]+|\b(?:but|however|although|though)\b|(?:কিন্তু|তবে))/i)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);
}

function isNegated(clause: string, match: RegExpExecArray): boolean {
  if (NEGATION_AFTER_OPENER.test(match[0])) return true;
  const window = clause.slice(Math.max(0, match.index - 48), match.index);
  if (NEGATION_BEFORE.test(window)) return true;
  const after = clause.slice(match.index + match[0].length);
  return BANGLA_NEGATION_AFTER.test(after);
}

/**
 * Distinguishes a historical mention ("I fainted once ten years ago") from an
 * acute event ("I just passed out"), so past medical history does not trigger
 * emergency guidance on its own.
 */
const HISTORICAL_AFTER =
  /\b(?:once|years?\s+ago|months?\s+ago|weeks?\s+ago|in\s+the\s+past|when\s+i\s+was\s+(?:a\s+)?(?:kid|child|little|young)|long\s+time\s+ago|used\s+to)\b/i;

const HISTORICAL_AFTER_BANGLA =
  /(?:বছর|মাস|সপ্তাহ|দিন)\s*(?:আগে|পূর্বে)|অনেক\s*(?:দিন|বছর)\s*(?:আগে|পূর্বে)|ছোটবেলায়|শৈশবে/;

const BANGLA_PAST_MARKER = /(?:গিয়েছিলাম|গিয়েছিল|হয়েছিলাম|হয়েছিল|করেছিলাম|করেছিল)/;

const ACUTE_NOW = /\b(?:just|now|right\s+now|today|currently|still)\b|এখন|এইমাত্র|আবার/i;

function isHistoricalMention(clause: string, match: RegExpExecArray): boolean {
  if (match[0].length === 0 || ACUTE_NOW.test(match[0])) return false;

  const after = clause.slice(match.index + match[0].length, match.index + match[0].length + 64);
  if (HISTORICAL_AFTER.test(after) || HISTORICAL_AFTER_BANGLA.test(after)) return true;

  // Bangla often puts the time phrase before the symptom and uses a past verb.
  const before = clause.slice(Math.max(0, match.index - 48), match.index);
  return (
    HISTORICAL_AFTER_BANGLA.test(before) &&
    !ACUTE_NOW.test(clause) &&
    BANGLA_PAST_MARKER.test(clause)
  );
}

/** Screens a user message for potentially urgent symptoms (not clinical triage). */
export function screenForEmergency(text: string): EmergencyAssessment {
  if (typeof text !== 'string' || text.trim().length === 0) return { emergency: false };

  const clauses = splitClauses(normalizeForScreening(text));

  for (const clause of clauses) {
    for (const { category, pattern } of PATTERNS) {
      const global = new RegExp(
        pattern.source,
        pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
      );
      let match: RegExpExecArray | null;

      while ((match = global.exec(clause)) !== null) {
        if (!isNegated(clause, match) && !isHistoricalMention(clause, match)) {
          return {
            emergency: true,
            category,
            message:
              category === 'self_harm' ? EMERGENCY_GUIDANCE.selfHarm : EMERGENCY_GUIDANCE.general,
          };
        }

        if (match[0].length === 0) global.lastIndex += 1;
      }
    }
  }

  return { emergency: false };
}

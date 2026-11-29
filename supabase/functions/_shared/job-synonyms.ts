/**
 * Arabic ⇄ English job-title, skill and location synonyms.
 *
 * Qatar's job boards mix Arabic and English listings. A candidate whose profile
 * says "Accountant" should still match "محاسب", and a search for "مهندس مدني"
 * should also query "civil engineer". This module is dependency-free so it can
 * run inside Supabase edge functions (Deno) and in the browser (Vite).
 *
 * It deliberately uses a curated dictionary rather than machine translation:
 * job-board titles are short, repetitive and full of Gulf-specific terms
 * (QID, transferable visa, Doha), which a general translator often misses.
 */

type SynonymEntry = [arabic: string, english: string];

/**
 * Curated dictionary. Arabic keys are normalized before lookup, so they are
 * written here without diacritics and with normalized alef/ta-marbuta forms.
 * Longer phrases must be matched before their shorter components ("محاسب اول"
 * before "محاسب"); the matcher below sorts by token length.
 */
const SYNONYMS: SynonymEntry[] = [
  // ── Job titles: finance / office ────────────────────────────────────────
  ['محاسب اول', 'senior accountant'],
  ['محاسب رئيسي', 'chief accountant'],
  ['محاسب قانوني', 'auditor'],
  ['مدير حسابات', 'accounting manager'],
  ['مدير مالي', 'finance manager'],
  ['محلل مالي', 'financial analyst'],
  ['محاسب', 'accountant'],
  ['محاسبه', 'accountant'],
  ['مراجع', 'auditor'],
  ['امين صندوق', 'cashier'],
  ['كاشير', 'cashier'],
  ['مدير مكتب', 'office manager'],
  ['سكرتير', 'secretary'],
  ['سكرتيره', 'secretary'],
  ['موظف استقبال', 'receptionist'],
  ['مساعد اداري', 'administrative assistant'],
  ['مدخل بيانات', 'data entry'],
  ['موظف', 'clerk'],
  ['اداري', 'administrative'],
  ['مدير', 'manager'],
  ['مساعد', 'assistant'],
  ['متدرب', 'intern'],
  ['متطوع', 'volunteer'],

  // ── Job titles: HR / business ───────────────────────────────────────────
  ['مدير موارد بشريه', 'hr manager'],
  ['اخصائي موارد بشريه', 'hr specialist'],
  ['موارد بشريه', 'human resources'],
  ['اخصائي توظيف', 'recruiter'],
  ['مسؤول توظيف', 'recruitment officer'],
  ['مدير مبيعات', 'sales manager'],
  ['مندوب مبيعات', 'sales representative'],
  ['تنفيذي مبيعات', 'sales executive'],
  ['ممثل مبيعات', 'sales representative'],
  ['مدير تسويق', 'marketing manager'],
  ['اخصائي تسويق', 'marketing specialist'],
  ['تسويق', 'marketing'],
  ['خدمه العملاء', 'customer service'],
  ['علاقات عامه', 'public relations'],
  ['مدير مشتريات', 'procurement manager'],
  ['مشتريات', 'procurement'],
  ['لوجستيات', 'logistics'],
  ['سلسله التوريد', 'supply chain'],
  ['امين مخزن', 'storekeeper'],
  ['مدير مخزون', 'inventory manager'],
  ['مدير مشاريع', 'project manager'],
  ['منسق مشاريع', 'project coordinator'],
  ['اداره مشاريع', 'project management'],
  ['مدير عمليات', 'operations manager'],
  ['مدير اعمال', 'business manager'],
  ['تطوير اعمال', 'business development'],
  ['مدير عام', 'general manager'],

  // ── Job titles: engineering / construction ──────────────────────────────
  ['مهندس مدني', 'civil engineer'],
  ['مهندس معماري', 'architect'],
  ['مهندس معماري اول', 'senior architect'],
  ['مهندس كهرباء', 'electrical engineer'],
  ['مهندس ميكانيكا', 'mechanical engineer'],
  ['مهندس مشاريع', 'project engineer'],
  ['مهندس موقع', 'site engineer'],
  ['مهندس تخطيط', 'planning engineer'],
  ['مهندس سلامه', 'safety engineer'],
  ['مهندس جوده', 'quality engineer'],
  ['مهندس شبكات', 'network engineer'],
  ['مهندس برمجيات', 'software engineer'],
  ['مهندس انشائي', 'structural engineer'],
  ['مهندس', 'engineer'],
  ['مدير مشروع', 'project manager'],
  ['مدير موقع', 'site manager'],
  ['مراقب موقع', 'site supervisor'],
  ['مشرف', 'supervisor'],
  ['مفتش', 'inspector'],
  ['مساح', 'surveyor'],
  ['رسام خرائط', 'draftsman'],
  ['فني كهرباء', 'electrician'],
  ['فني تكييف', 'hvac technician'],
  ['فني سباكه', 'plumber'],
  ['فني', 'technician'],
  ['كهربائي', 'electrician'],
  ['سباك', 'plumber'],
  ['نجار', 'carpenter'],
  ['حداد', 'welder'],
  ['بناء', 'mason'],
  ['عامل بناء', 'construction worker'],
  ['عامل', 'laborer'],
  ['ميكانيكي', 'mechanic'],
  ['سائق', 'driver'],
  ['سائق شاحنه', 'truck driver'],
  ['حارس امن', 'security guard'],
  ['امن', 'security'],
  ['عامل نظافه', 'cleaner'],
  ['نظافه', 'cleaning'],

  // ── Job titles: IT / design / media ────────────────────────────────────
  ['تقنيه معلومات', 'information technology'],
  ['تكنولوجيا المعلومات', 'information technology'],
  ['مدير تقني', 'it manager'],
  ['مهندس نظم', 'systems engineer'],
  ['مطور ويب', 'web developer'],
  ['مطور تطبيقات', 'application developer'],
  ['مطور', 'developer'],
  ['مبرمج', 'programmer'],
  ['محلل نظم', 'systems analyst'],
  ['محلل بيانات', 'data analyst'],
  ['عالم بيانات', 'data scientist'],
  ['مسؤول شبكات', 'network administrator'],
  ['دعم فني', 'technical support'],
  ['امن سيبراني', 'cybersecurity'],
  ['مصمم جرافيك', 'graphic designer'],
  ['مصمم', 'designer'],
  ['مصمم داخلي', 'interior designer'],
  ['سوشيال ميديا', 'social media'],
  ['مصور', 'photographer'],
  ['محرر', 'editor'],
  ['صحفي', 'journalist'],

  // ── Job titles: education / health / hospitality ───────────────────────
  ['معلم', 'teacher'],
  ['مدرس', 'teacher'],
  ['معلمه', 'teacher'],
  ['استاذ', 'professor'],
  ['مدير مدرسه', 'school principal'],
  ['ممرض', 'nurse'],
  ['ممرضه', 'nurse'],
  ['طبيب', 'doctor'],
  ['صيدلي', 'pharmacist'],
  ['فني مختبر', 'lab technician'],
  ['اخصائي تغذيه', 'nutritionist'],
  ['طباخ', 'chef'],
  ['شيف', 'chef'],
  ['نادل', 'waiter'],
  ['باريستا', 'barista'],
  ['مدير مطعم', 'restaurant manager'],
  ['حلاق', 'barber'],
  ['خياط', 'tailor'],
  ['محامي', 'lawyer'],
  ['مستشار قانوني', 'legal counsel'],
  ['مدرب شخصي', 'personal trainer'],
  ['مدرب لياقه', 'fitness trainer'],
  ['مدربه', 'trainer'],
  ['مدرب', 'trainer'],
  ['لياقه بدنيه', 'fitness'],
  ['لياقه', 'fitness'],
  ['جيم', 'gym'],
  ['نادي رياضي', 'gym'],

  // ── Skills / competencies ───────────────────────────────────────────────
  ['التواصل', 'communication'],
  ['مهارات التواصل', 'communication skills'],
  ['القياده', 'leadership'],
  ['العمل الجماعي', 'teamwork'],
  ['اداره الوقت', 'time management'],
  ['حل المشكلات', 'problem solving'],
  ['التفكير التحليلي', 'analytical thinking'],
  ['مايكروسوفت اوفيس', 'microsoft office'],
  ['اوفيس', 'office'],
  ['اكسل', 'excel'],
  ['وورد', 'word'],
  ['بوربوينت', 'powerpoint'],
  ['المحاسبه', 'accounting'],
  ['المبيعات', 'sales'],
  ['التسويق', 'marketing'],
  ['اداره المشاريع', 'project management'],
  ['البرمجه', 'programming'],
  ['التصميم', 'design'],
  ['خدمه العملاء', 'customer service'],
  ['اللغه الانجليزيه', 'english'],
  ['اللغه العربيه', 'arabic'],
  ['لغه عربيه', 'arabic'],
  ['لغه انجليزيه', 'english'],
  ['رخصه قياده', 'driving licence'],
  ['شهاده', 'certificate'],
  ['بكالوريوس', 'bachelor'],
  ['دبلوم', 'diploma'],
  ['خبره', 'experience'],
  ['سنوات', 'years'],
  ['سنه', 'year'],
  ['شهور', 'months'],
  ['شهر', 'month'],

  // ── Seniority / contract terms ──────────────────────────────────────────
  ['اول', 'senior'],
  ['رئيسي', 'chief'],
  ['مبتدئ', 'junior'],
  ['خبير', 'expert'],
  ['دوام كامل', 'full time'],
  ['دوام جزئي', 'part time'],
  ['عقد', 'contract'],
  ['مؤقت', 'temporary'],
  ['عن بعد', 'remote'],
  ['هجين', 'hybrid'],

  // ── Qatar locations ─────────────────────────────────────────────────────
  ['الدوحه', 'doha'],
  ['دوحه', 'doha'],
  ['قطر', 'qatar'],
  ['الوكره', 'al wakrah'],
  ['وكره', 'al wakrah'],
  ['الخور', 'al khor'],
  ['لوسيل', 'lusail'],
  ['مسيعيد', 'mesaieed'],
  ['دخان', 'dukhan'],
  ['الريان', 'al rayyan'],
  ['ريان', 'al rayyan'],
  ['الشمال', 'al shamal'],
  ['ام صلال', 'umm salal'],
  ['الظعاين', 'al daayen'],
];

/** Longest-first so "محاسب اول" is translated before the bare "محاسب". */
const PHRASES: Array<{ ar: string[]; en: string }> = SYNONYMS
  .map(([arabic, english]) => ({ ar: normalizeArabic(arabic).split(' '), en: english }))
  .sort((a, b) => b.ar.length - a.ar.length || b.ar.join(' ').length - a.ar.join(' ').length);

/** Normalize Arabic orthography without losing word boundaries. */
export function normalizeArabic(value: string): string {
  return String(value || '')
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '') // tashkeel / Quranic marks
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hasArabic(value: string): boolean {
  return /[\u0600-\u06FF]/.test(String(value || ''));
}

/** Replace known Arabic terms with their English equivalents, token-wise. */
export function translateArabicTerms(value: string): string {
  const normalized = normalizeArabic(value);
  if (!normalized) return '';
  const tokens = normalized.split(' ');
  const output: string[] = [];
  let index = 0;
  while (index < tokens.length) {
    let matched = false;
    for (const phrase of PHRASES) {
      const length = phrase.ar.length;
      if (index + length > tokens.length) continue;
      let equal = true;
      for (let offset = 0; offset < length; offset += 1) {
        if (tokens[index + offset] !== phrase.ar[offset]) {
          equal = false;
          break;
        }
      }
      if (!equal) continue;
      output.push(phrase.en);
      index += length;
      matched = true;
      break;
    }
    if (!matched) {
      output.push(tokens[index]);
      index += 1;
    }
  }
  return output.join(' ');
}

/**
 * Text normalized for matching: Latin lowercase tokens plus English
 * translations of Arabic terms, followed by the original Arabic tokens.
 * Keeping both sides means an English query can hit an Arabic job title and an
 * Arabic query can hit an English one.
 */
export function normalizeMultilingualText(value: string): string {
  const normalized = normalizeArabic(value);
  if (!normalized) return '';
  if (!hasArabic(normalized)) return normalized;
  const translated = translateArabicTerms(normalized);
  return `${translated} ${normalized}`.replace(/\s+/g, ' ').trim();
}

export function tokenizeMultilingual(value: string): string[] {
  return normalizeMultilingualText(value).split(' ').filter((token) => token.length >= 2);
}

/** Search variants: the raw query plus its English translation when different. */
export function queryVariants(query: string): string[] {
  const raw = String(query || '').trim();
  if (!raw) return [];
  // English first: the external boards we query are English-language sites,
  // even when the candidate typed an Arabic title.
  const variants: string[] = [];
  if (hasArabic(raw)) {
    const translated = translateArabicTerms(raw);
    if (translated && normalizeArabic(translated) !== normalizeArabic(raw)) {
      variants.push(translated);
    }
  }
  variants.push(raw);
  return [...new Set(variants)];
}

/** True when every meaningful query token appears in the job text. */
export function textMatchesQuery(text: string, query: string): boolean {
  const haystack = normalizeMultilingualText(text);
  if (!haystack) return false;
  const haystackTokens = new Set(haystack.split(' '));
  // Try each language variant independently. A mixed normalized query would
  // otherwise demand both the English translation and the Arabic words, which
  // no single-language listing can satisfy.
  return queryVariants(query).some((variant) => {
    const normalizedQuery = normalizeMultilingualText(variant);
    if (!normalizedQuery) return true;
    if (haystack.includes(normalizedQuery)) return true;
    const queryTokens = normalizedQuery.split(' ').filter((token) => token.length >= 2);
    if (queryTokens.length === 0) return false;
    return queryTokens.every((token) => haystackTokens.has(token));
  });
}

/** Job-feed free-text search across title, company, location and description. */
export function matchesJobSearch(
  job: { title?: string | null; company?: string | null; location?: string | null; description?: string | null },
  query: string,
): boolean {
  if (!String(query || '').trim()) return true;
  return textMatchesQuery(
    [job.title, job.company, job.location, job.description].filter(Boolean).join(' '),
    query,
  );
}

/** Titles are related when one contains the other or their tokens mostly overlap. */
export function titlesRelated(left: string, right: string): boolean {
  const a = normalizeMultilingualText(left);
  const b = normalizeMultilingualText(right);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const stop = new Set(['senior', 'junior', 'lead', 'chief', 'head', 'the', 'and', 'of', 'in', 'at']);
  const aTokens = a.split(' ').filter((token) => token.length >= 2 && !stop.has(token));
  const bTokens = b.split(' ').filter((token) => token.length >= 2 && !stop.has(token));
  if (aTokens.length === 0 || bTokens.length === 0) return false;
  const bSet = new Set(bTokens);
  const matched = aTokens.filter((token) => bSet.has(token)).length;
  return matched / Math.max(aTokens.length, bTokens.length) >= 0.6;
}

/** True when the job text names a skill (Arabic or English). */
export function textContainsTerm(text: string, term: string): boolean {
  const normalizedTerm = normalizeMultilingualText(term);
  if (!normalizedTerm) return false;
  const haystack = normalizeMultilingualText(text);
  return haystack.includes(normalizedTerm);
}

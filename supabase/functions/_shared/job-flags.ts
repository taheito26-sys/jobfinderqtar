// Pure TypeScript module shared by the Deno edge functions and the React app.
// Keep it dependency-free: no Deno, Node or DOM APIs.

export type FlagSeverity = "info" | "warning" | "critical";

export interface JobFlag {
  code: string;
  label: string;
  severity: FlagSeverity;
}

export interface JobFlags {
  eligibility: JobFlag[];
  warnings: JobFlag[];
  listing_page: boolean;
  computed_at: string;
}

export interface JobFlagInput {
  title?: string | null;
  company?: string | null;
  description?: string | null;
  requirements?: unknown;
  url?: string | null;
}

const EMPTY_FLAGS: JobFlags = {
  eligibility: [],
  warnings: [],
  listing_page: false,
  computed_at: "",
};

export function emptyJobFlags(): JobFlags {
  return { ...EMPTY_FLAGS, eligibility: [], warnings: [] };
}

function pushFlag(list: JobFlag[], flag: JobFlag) {
  if (!list.some((existing) => existing.code === flag.code)) list.push(flag);
}

// ---------------------------------------------------------------------------
// URL classification: search/listing pages must never become "jobs".
// ---------------------------------------------------------------------------

export function classifyJobUrl(rawUrl?: string | null): { isListing: boolean; reason?: string } {
  const value = String(rawUrl || "").trim();
  if (!value) return { isListing: false };
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { isListing: false };
  }

  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const path = parsed.pathname.toLowerCase().replace(/\/+$/, "") || "/";
  const search = parsed.search.toLowerCase();
  const hasQuery = /(^|&)(q|query|queries|keyword|keywords|search|k|st|jobsearch|txtkeywords|position|title)=/.test(
    search.replace(/^\?/, "&")
  );

  const listing = (reason: string) => ({ isListing: true, reason });

  // Indeed: /q-<title>-jobs.html, /m/jobs, or any search query.
  if (host.includes("indeed.")) {
    if (/\/q-[^/]*-jobs\.html$/.test(path)) return listing("indeed listing page");
    if (hasQuery) return listing("indeed search query");
    if (/^\/(m\/)?jobs\/?$/.test(path)) return listing("indeed jobs index");
  }

  // LinkedIn: /jobs/search, /jobs/collections. Detail pages contain /jobs/view/<id>.
  if (host.includes("linkedin.com")) {
    if (/\/jobs\/(search|collections)/.test(path)) return listing("linkedin search page");
    if (hasQuery) return listing("linkedin search query");
  }

  // Bayt: detail pages end with a numeric id (/en/jobs/slug-12345678/);
  // /en/<country>/jobs/ or /en/jobs/ without an id are listing pages.
  if (host.includes("bayt.com")) {
    if (/-\d{5,}$/.test(path)) return { isListing: false };
    if (/\/jobs\/?$/.test(path)) return listing("bayt listing page");
    if (hasQuery) return listing("bayt search query");
  }

  // GulfTalent: details are /jobs/at/<slug>-<id>; /jobs or /jobs/at is the index.
  if (host.includes("gulftalent.com")) {
    if (/\/jobs\/at\/?$/.test(path) || /\/jobs\/?$/.test(path)) return listing("gulftalent listing page");
    if (/\/jobs\/at\/[^/]+-\d+$/.test(path)) return { isListing: false };
    if (hasQuery) return listing("gulftalent search query");
  }

  // Naukrigulf: detail URLs end with -jid-<digits> (e.g.
  // /pharmacist-jobs-in-doha-qatar-in-carencure-group-...-jid-161126501805)
  // or contain -J<digits>; search pages use /job-search or -jobs-in-.
  // Detail URLs also contain "-jobs-in-", so this check must run first.
  if (host.includes("naukrigulf.com")) {
    if (/-jid-\d{4,}$/.test(path) || /-j\d{4,}$/.test(path) || /\/job\/[^/]+-j\d+/.test(path)) {
      return { isListing: false };
    }
    if (/-jobs-in-|-job-search|\/job-search|^\/jobs\/?$/.test(path)) return listing("naukrigulf listing page");
    if (hasQuery) return listing("naukrigulf search query");
  }

  // Generic signals across all other boards.
  if (/^\/(jobs?|job-search|search|careers?)\/?$/.test(path)) return listing("generic jobs index");
  if (/\/jobs?\/(search|results?)\/?$/.test(path)) return listing("generic search page");
  if (hasQuery) return listing("search query");

  return { isListing: false };
}

export function isListingUrl(rawUrl?: string | null): boolean {
  return classifyJobUrl(rawUrl).isListing;
}

// ---------------------------------------------------------------------------
// Eligibility signals
// ---------------------------------------------------------------------------

const ELIGIBILITY_RULES: Array<{ code: string; label: string; severity: FlagSeverity; pattern: RegExp }> = [
  {
    code: "qatari_nationals_only",
    label: "Qatari nationals only",
    severity: "info",
    pattern: /\bqatari\s+(nationals?|citizens?)\b|\bnationals?\s+of\s+qatar\b|قطري(ين|ون)?\s+فقط/i,
  },
  {
    code: "gcc_nationals_only",
    label: "GCC nationals only",
    severity: "info",
    pattern: /\bgcc\s+(nationals?|citizens?)\b/i,
  },
  {
    code: "arab_nationals_only",
    label: "Arab nationals preferred/required",
    severity: "info",
    pattern: /\barab\s+(nationals?|females?|males?)\b|\barabs?\s+only\b/i,
  },
  {
    code: "gender_female_only",
    label: "Female candidates only",
    severity: "info",
    pattern: /\b(females?|women)\s+(candidates?\s+)?only\b|\bonly\s+(for\s+)?(females?|women)\b|\barab\s+female\b|\bfemale\s+applicants?\b/i,
  },
  {
    code: "gender_male_only",
    label: "Male candidates only",
    severity: "info",
    pattern: /\b(males?|men)\s+(candidates?\s+)?only\b|\bonly\s+(for\s+)?(males?|men)\b|\bmale\s+applicants?\b/i,
  },
  {
    code: "arabic_required",
    label: "Arabic required",
    severity: "info",
    pattern:
      /\b(fluent|proficient|native)\s+(in\s+)?arabic\b|\barabic\s+(is\s+)?(a\s+)?(must|required|mandatory|essential)\b|\bbilingual\s+arabic\b|\barabic\s+speaker\b|\bgood\s+command\s+of\s+(the\s+)?arabic\b/i,
  },
  {
    code: "in_country_required",
    label: "Must be in Qatar (valid QID / transferable visa)",
    severity: "warning",
    pattern:
      /\bvalid\s+qid\b|\bqatar\s+id\s+holder\b|\bmust\s+be\s+(currently\s+)?(in|residing\s+in)\s+qatar\b|\blocally\s+available\b|\binside\s+qatar\b|\btransferable\s+visa\b|\bvisa\s+(is\s+)?transferable\b|\bavailable\s+in\s+qatar\b|\bcurrently\s+in\s+qatar\b/i,
  },
  {
    code: "driving_licence",
    label: "Driving licence required",
    severity: "info",
    pattern: /\b(qatari|gcc|international|valid)?\s*driv(ing|er'?s)\s+licen[cs]e\b/i,
  },
];

const SPONSORSHIP_RULE = /\bvisa\s+sponsorship\b|\bsponsorship\s+(is\s+)?available\b|\bwe\s+(will\s+)?provide\s+(a\s+)?(work\s+)?visa\b/i;

// ---------------------------------------------------------------------------
// Scam / quality warnings
// ---------------------------------------------------------------------------

const WARNING_RULES: Array<{ code: string; label: string; severity: FlagSeverity; pattern: RegExp }> = [
  {
    code: "fee_request",
    label: "Asks for a fee or deposit — likely a scam",
    severity: "critical",
    pattern:
      /\b(visa|processing|application|registration|security|agency|recruitment|training)\s+(fee|fees|deposit)\b|\bpay\s+(a\s+|the\s+)?(fee|deposit|amount)\b|\bpayment\s+(is\s+)?required\b|\btransfer\s+(the\s+)?(money|funds|amount)\b|\bfee\s+(of|is)\s+(qar|usd|\$)/i,
  },
  {
    code: "whatsapp_only",
    label: "Apply via WhatsApp only — verify before sharing documents",
    severity: "warning",
    pattern:
      /\bwhatsapp\s+only\b|\bonly\s+(via|through|on)\s+whatsapp\b|\bcontact\s+(us\s+)?(via|on|through)\s+whatsapp\b|\b(send|share)\s+(your\s+)?(cv|resume)\s+(via|on|to)\s+whatsapp\b|\bwhatsapp\s+(your\s+)?(cv|resume)\b/i,
  },
  {
    code: "passport_copy",
    label: "Requests passport copy up front — share only after verifying the employer",
    severity: "warning",
    pattern: /\b(send|provide|submit|attach)\s+(a\s+)?(copy\s+of\s+)?(your\s+)?passport\b|\bpassport\s+copy\b|\bpassport\s+size\s+photograph?\s+required\b/i,
  },
  {
    code: "personal_email_contact",
    label: "Applies through a personal email address",
    severity: "warning",
    pattern: /[\w.+-]+@(gmail|yahoo|hotmail|outlook|live|icloud|aol)\.(com|net|co\.uk|fr|de)\b/i,
  },
  {
    code: "noc_required",
    label: "Still asks for an NOC — outdated in Qatar (NOC requirement was abolished)",
    severity: "warning",
    pattern: /\bnoc\s+(required|is\s+required|needed)\b|\bno[-\s]objection\s+certificate\b|\bwith\s+(a\s+)?valid\s+noc\b|\bnoc\s+from\s+(the\s+)?current\s+employer\b/i,
  },
];

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function collectText(input: JobFlagInput): string {
  const parts: string[] = [];
  parts.push(String(input.title || ""));
  parts.push(String(input.company || ""));
  parts.push(String(input.description || ""));
  const requirements = input.requirements;
  if (Array.isArray(requirements)) {
    for (const item of requirements) parts.push(String(item || ""));
  } else if (typeof requirements === "string") {
    parts.push(requirements);
  }
  return parts.join("\n").replace(/\s+/g, " ").trim();
}

export function computeJobFlags(input: JobFlagInput): JobFlags {
  const text = collectText(input);
  const flags = emptyJobFlags();

  const urlInfo = classifyJobUrl(input.url);
  flags.listing_page = urlInfo.isListing;

  if (!text) return flags;

  for (const rule of ELIGIBILITY_RULES) {
    if (rule.pattern.test(text)) {
      pushFlag(flags.eligibility, { code: rule.code, label: rule.label, severity: rule.severity });
    }
  }
  if (SPONSORSHIP_RULE.test(text)) {
    pushFlag(flags.eligibility, {
      code: "visa_sponsorship",
      label: "Visa sponsorship offered",
      severity: "info",
    });
  }

  for (const rule of WARNING_RULES) {
    if (rule.pattern.test(text)) {
      pushFlag(flags.warnings, { code: rule.code, label: rule.label, severity: rule.severity });
    }
  }

  if (flags.listing_page) {
    pushFlag(flags.warnings, {
      code: "listing_page",
      label: "This URL is a search/listing page, not a single job",
      severity: "warning",
    });
  }

  flags.computed_at = new Date().toISOString();
  return flags;
}

export function hasScamWarning(flags?: JobFlags | null): boolean {
  if (!flags?.warnings?.length) return false;
  return flags.warnings.some((flag) => flag.code !== "noc_required" && flag.code !== "listing_page");
}

export function flagsFromRawData(rawData: unknown): JobFlags | null {
  const raw = (rawData || {}) as Record<string, unknown>;
  const flags = raw.flags as JobFlags | undefined;
  if (!flags || typeof flags !== "object") return null;
  return {
    eligibility: Array.isArray(flags.eligibility) ? flags.eligibility : [],
    warnings: Array.isArray(flags.warnings) ? flags.warnings : [],
    listing_page: Boolean(flags.listing_page),
    computed_at: String(flags.computed_at || ""),
  };
}

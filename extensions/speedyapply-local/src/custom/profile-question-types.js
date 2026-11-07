// Shared question types. Recognition only: Profile facts, country/precision
// checks and actual option selection remain in profile-answers. No website,
// company or saved-value lookup. Each field has one question grammar; a new
// phrasing extends that grammar.
import { disclosureQuestion } from "./disclosure-question.js";
const normalize = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
const questionText = (question) =>
  normalize(question)
    .replace(/[\s*✱]+$/g, "")
    .replace(/\s*\((?:optional|required)\)([?:.]?)$/, "$1");

// Some wrappers repeat the caption and all option labels as help text. This
// adds no condition, but any text beyond those exact readings still does.
export function hasAdditionalDescription(question, context = {}) {
  const caption = (text) => questionText(text).replace(/[\s*✱?:.]+$/g, "");
  const description = caption(context.description);
  if (!description || description === caption(question)) return false;
  // A date control's own state ("current value is MM/DD/YYYY / /") is a
  // format hint or the value already entered, not an instruction.
  if (
    !description
      .replace(/\bcurrent value is\b/g, " ")
      .replace(/\b(?:mm|dd|yyyy|yy|\d{1,4})\b/g, " ")
      .replace(/[\s/.\-:]+/g, "")
  )
    return false;
  const options = (context.options || []).map((option) =>
    questionText(typeof option === "string" ? option : option.label),
  );
  return ![
    options.join(" "),
    [questionText(question), ...options].join(" "),
  ].some((text) => caption(text) === description);
}
function consentMatch(question, context = {}) {
  if (
    context.topicHint !== "consent" &&
    !/\b(?:i (?:agree|consent|acknowledge|certify|accept)|consent to|privacy (?:policy|notice)|gdpr|arbitration|terms (?:of|and))\b/i.test(
      question,
    )
  )
    return null;
  return {
    topic: "consent",
    kind: "consent",
    field: "consent",
    profileOnly: true,
  };
}
function classifyWorkFact(q) {
  // Detail requests can contain a yes/no clause inside them. Its answer is
  // not the requested place, person, date or explanation.
  if (
    /^(?:(?:question body|questionbody)\s*)?(?:\d+[.)]\s*)?(?:which|where|when|who|what|how|(?:please\s+)?(?:list|describe|explain|provide|specify|enter|type))\b/.test(
      q,
    )
  )
    return null;
  const rule = (key, topic, extra = {}) => ({
    field: "applicationData." + key,
    topic,
    kind: "work-fact",
    ...extra,
  });
  // Funding a move is a separate fact from willingness to relocate or work
  // onsite. Keep both positive and negative assistance questions unowned.
  if (
    /\brelocat\w*\b/.test(q) &&
    /\b(?:assistance|support|reimbursement|package|expense|expenses|cost|costs|self.fund\w*)\b/.test(
      q,
    )
  )
    return null;
  // Personal facts about residence, eligibility, dates or availability are
  // independent of willingness. A preference cannot satisfy those clauses.
  const compound =
    /\b(?:authori[sz]\w*|citizen\w*|visa|sponsor\w*|clearance|hours?\s*(?:per|a|\/)|\d+\s*h(?:ou)?rs?|arbitration|waiver|contract|binding agreement|within \d+ (?:days|weeks)|by (?:the )?(?:start|hire)|not willing|not able|cannot|unable|unwilling)\b/.test(
      q,
    );
  const dated =
    /\b(?:during|between|from|through|until|starting|beginning|before|after|by)\s+[^?.]*\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|winter|20\d{2})\b/.test(
      q,
    );
  const related =
    /\b(?:relatives?|family|household|related to|personal relationship|close friends?|romantic relationship|significant relationships?)\b|亲属|近亲|家庭成员|^do you know anyone/.test(
      q,
    );
  const employment =
    /\b(?:work|works|working|employ\w*|board|director|leadership|senior|partner|affiliat\w*|business dealings)\b|任职|受雇|工作|关联/.test(
      q,
    );
  const directRelation =
    /^(?:(?:question body|questionbody)\s*)?(?:\d+[.)]\s*)?(?:to (?:the best of )?your knowledge,?\s*)?(?:do you have|do you know|do any of your|does (?:any|a)|is any member|are you (?:related|a relative)|have (?:any of )?your|to help us avoid conflicts)/.test(
      q,
    ) ||
    /\bplease indicate if you have (?:relatives|significant relationships)/.test(
      q,
    ) ||
    /我有(?:一位)?近亲|是否.*(?:亲属|家庭成员)/.test(q);
  // A blanket absence is useful across companies. A positive relationship
  // needs the specific person/company, and applicant history is a separate fact.
  if (
    related &&
    employment &&
    directRelation &&
    !/\b(?:have you|are you,? or|you (?:and|or) (?:a |any |your )?(?:close |immediate )?family|confirm|certify|agree|acknowledge|not have|no relatives|disability|veteran|criminal|convict\w*|(?:and|or) (?:are|do) you|(?:any|your) (?:outside business activit\w*|investment|intellectual property))\b/.test(
      q,
    )
  )
    return rule("hasRelatedPeopleAtWork", "work_relationships");
  if (compound || dated) return null;
  const acknowledgement =
    /^do you acknowledge that this is (?:a |an )?(?:hybrid|on[ -]?site|in[ -]?office) (?:role|position)\b/.test(
      q,
    );
  const willingness =
    acknowledgement ||
    /^can you work (?:from|at|in)\b/.test(q) ||
    /\b(?:are you|would you be|will you be|do you|can you|are or will you be)\s+(?:(?:also|still|currently)\s+)?(?:willing(?:\s*(?:and|or|\/)\s*able)?|able|available|open|interested|prepared|intend)|\bare you able to comply\b|\bis this acceptable to you\b/.test(
      q,
    );
  if (
    (willingness || /\bor (?:intend|plan) to relocate\b/.test(q)) &&
    /\brelocat(?:e|ing|ion)\b/.test(q) &&
    !/\b(?:assistance do you need|require (?:relocation )?assistance|need (?:relocation )?assistance)\b/.test(
      q,
    )
  )
    return rule("willingToRelocate", "relocation", {
      residenceAlternative:
        /\bor\b/.test(q) && /\b(?:reside|live|living|commut\w*)\b/.test(q),
    });
  if (
    (willingness || /\bwould you consider\b/.test(q)) &&
    /\b(?:travell?(?:ing)?|attend on-?site interviews)\b/.test(q)
  )
    return rule("willingToTravel", "travel");
  if (
    willingness &&
    /\bon[ -]?site\b|\bin[ -]?office\b|\bhybrid\b|\b(?:office|headquarters|hq)\b/.test(
      q,
    ) &&
    /\b(?:work|working|being|come|coming|commute|adhere|comply|require\w*|schedule|onsite|on-site)\b/.test(
      q,
    )
  )
    return rule("willingToWorkOnsite", "onsite");
  return null;
}
// Each table lists question grammars, not single sentences; the first row whose
// pattern matches decides, and a row's result may read the match.
function rows(list) {
  return (question) => {
    const q = questionText(question);
    for (const [pattern, result] of list) {
      const match = q.match(pattern);
      if (match)
        return typeof result === "function" ? result(match, q) : { ...result };
    }
    return null;
  };
}
const personal = (topic, field) => ({
  topic,
  field,
  kind: "text",
  personal: true,
});
const education = (key) => ({
  topic: "education_" + key,
  field: "educationData." + key,
  educationField: key,
  kind: key === "gpa" ? "gpa" : "text",
});
const dateKind = (q) =>
  /\bday\b|\bdd\b/.test(q)
    ? "exact-date"
    : /\bmonth\b/.test(q) && !/\byear\b/.test(q)
      ? "month"
      : /\byear\b/.test(q) && !/\bmonth\b/.test(q)
        ? "year"
        : "month-year";
const startDate = {
  topic: "start_date",
  field: "applicationData.earliestStartDate",
  kind: "exact-date",
  personal: true,
};
// Base entries own their Profile fact: a missing fact is reported as a Profile
// gap. Additional entries leave a missing fact to saved answers and the answer
// service.
const topics = {
  consent: [{ priority: -20, match: consentMatch }],
  legal_history: [
    {
      priority: 10000,
      match(question) {
        return /\b(?:citizenship|citizen|nationality|lawful permanent resident|intellectual property)\b/i.test(
          question,
        ) ||
          (/\b(?:government|department of defense|dod|military)\b/i.test(
            question,
          ) &&
            /\b(?:employee|employed|employment)\b/i.test(question))
          ? { topic: "legal_history", managed: false }
          : null;
      },
    },
  ],
  education: [
    {
      priority: 0,
      additional: false,
      match: rows([
        [
          /^(?:school|education|institution) type[?:.]?$/,
          {
            topic: "education_type",
            field: "educationData.schoolType",
            kind: "education-type",
          },
        ],
        [
          /^(?:graduated|have you graduated)[?.]?$/,
          {
            topic: "graduated",
            field: "educationData.endDate",
            kind: "graduated",
          },
        ],
        [
          /^(?:(?:what|which) term (?:did|will|do) you(?: \(or (?:will|did) you\))? graduate(?: in)?|what is your (?:expected|anticipated) graduation (?:term|timeline))[?.:]?$/,
          {
            topic: "graduation",
            field: "educationData.endDate",
            kind: "month-year",
            termOptionsOnly: true,
          },
        ],
        [
          /^(?:please select your (?:school|college|university)(?: from the list)?|name of (?:your )?(?:school|college|university)|(?:school|college|university|school \/ university)(?: name)?|(?:what|which) (?:school|college|university) (?:(?:do|did) you (?:currently )?attend|are you (?:currently )?attending)|what is the name of the (?:school|college|university|institution)(?: or (?:school|college|university|institution))? you (?:currently )?attend(?: or (?:most recently )?attended)?)[?:.]?$/,
          education("school"),
        ],
        [
          /^(?:undergrad(?:uate)? disciplines?(?:\(s\))?|please select your major(?: from the list)?|(?:school |college |university )?major(?:\(s\))?|(?:primary )?field of study|major \/ field of study|what is(?:\/was)? your (?:major(?: or field of study)?|field of study)|please indicate your (?:program )?major|what major(?: \/ area of study)? are you pursuing)[?:.]?$/,
          education("fieldOfStudy"),
        ],
        [
          /^(?:education level|degree(?: type)?|current or most recent degree|what degree are you (?:currently )?pursuing|what is your current degree program)[?:.]?$/,
          education("degree"),
        ],
        [
          /^(?:what is(?:\/was)? |please (?:indicate|provide|enter|share) |(?:similarly, )?we (?:also )?invite you to provide )?(?:your )?(?:(?:cumulative|undergraduate|most recent) )?gpa(?: and the scale your school uses \([^)]*\))?(?:, this (?:can|will) help us [^?]*)?[?:.]?$/,
          education("gpa"),
        ],
      ]),
    },
    {
      priority: 8,
      additional: false,
      match(question, context) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        if (
          /\bgraduat(?:e|ed|ing|ion)\b|degree completion|^when do you expect to (?:complete|finish) your (?:degree(?: program)?|studies)[?.:]?$/.test(
            q,
          )
        ) {
          if (
            /\b(?:high school|secondary|master|ph\.?d|doctor|spring|summer|fall|autumn|winter|term|timeline|push|delay|extend|before|after|between|within|range|eligible|attending|university of)\b/.test(
              q,
            ) ||
            (/\b(?:are|have|did|will|can|do) you\b/.test(q) &&
              !/\b(?:when|what|which)\b/.test(q)) ||
            /\b(?:19|20)\d{2}\b/.test(q)
          )
            return { topic: "graduation_condition", managed: false };
          const direct =
            /\b(?:when|what|which|expected|anticipated|estimated|graduation date|graduation year|graduation month|degree completion)\b/.test(
              q,
            );
          if (
            direct &&
            q.length < 240 &&
            !/\b(?:government|employment history|experience|gpa|school name)\b/.test(
              q,
            )
          ) {
            const month = /\bmonth\b/.test(q),
              year = /\byear\b/.test(q);
            const day = /\bday\b|\bdd\b/.test(q);
            return {
              topic: "graduation",
              field: "educationData.endDate",
              kind: day
                ? "exact-date"
                : month && !year
                  ? "month"
                  : year && !month
                    ? "year"
                    : "month-year",
            };
          }
          return { topic: "graduation_other", managed: false };
        }
        return null;
      },
    },
    {
      priority: 16,
      additional: true,
      match: rows([
        [
          /^(?:what|which) (?:degree|degree program) are you (?:currently )?enrolled in[?.:]?$/,
          { ...education("degree"), currentEducationOnly: true },
        ],
        [
          /^(?:are you (?:currently )?(?:in school|(?:enrolled|attending|studying)(?: (?:in|at) (?:a |an )?(?:college|university|school|degree(?:[- ]seeking)? program)| and actively pursuing a degree)?|a student)|current(?:ly)? student|still student)[?.:]?$/,
          {
            topic: "education_attending",
            field: "educationData.currentlyAttending",
            educationField: "currentlyAttending",
            kind: "education-boolean",
          },
        ],
        [
          /^(?:current (?:school|college|university|school \/ university)(?: name)?|(?:please (?:re-?\s?)?confirm )?the (?:school|college|university) you (?:currently )?attend)[?:.]?$/,
          education("school"),
        ],
        // A degree question that covers the current and the completed degree.
        [
          /^(?=.*\b(?:pursuing|current)\b)(?=.*\bcompleted\b)(?:what (?:is )?|please (?:confirm|indicate|select) )?(?:the |your )?(?:highest (?:level of )?(?:education|study)|degree level)\b/,
          education("degree"),
        ],
        [
          /^(?:what(?: is|'s) (?:your |the )?|please (?:confirm|provide|select|indicate) (?:your |the )?)?(?:highest (?:level of )?(?:completed|attained) (?:education|degree)|highest (?:degree|level of education|education level) (?:that )?(?:you have )?(?:completed|attained|earned|achieved)|highest educational qualification)[?.:]?$/,
          {
            topic: "completed_education",
            field: "applicationData.highestCompletedEducation",
            kind: "degree",
            personal: true,
          },
        ],
        [
          /^(?:for your (?:current|most recent|current \/ most recent) education,? )?(?:please (?:provide|indicate|enter|select) )?(?:the |your )?(?:gpa|result) scale[?.:]?$/,
          {
            topic: "education_gpa_scale",
            field: "educationData.gpa",
            kind: "gpa-scale",
          },
        ],
        [
          /^(?:what is )?your (?:current )?(?:overall |cumulative )?gpa \((?:please )?convert(?:ed)? to (?:a )?(\d+(?:\.\d+)?) scale\)\s*[?.:]?$/,
          (match) => ({ ...education("gpa"), requiredScale: Number(match[1]) }),
        ],
        [
          /^if you are (?:currently )?enrolled in .+? or have (?:just|recently) completed (?:one|it|a degree(?: program)?), please (?:indicate|provide|enter|share) your (?:cumulative |overall )?gpa[?.:]?$/,
          education("gpa"),
        ],
        [
          /^education end (month|year)[?.:]?$/,
          (match) => ({
            topic: "graduation",
            field: "educationData.endDate",
            kind: match[1],
          }),
        ],
        [
          /^(?:(?:education|school|college|university) (?:start|starting|enrollment) (?:date|month|year)|(?:what (?:is|was) your |please (?:provide|indicate) your )?(?:enrollment|matriculation) (?:date|month|year)|when did you (?:start|begin) (?:college|university|school)|start date at (?:your )?current (?:school|college|university))(?:\s*\([^)]*\))?[?.:]?$/,
          (match, q) => ({
            topic: "education_start",
            field: "educationData.startDate",
            kind: dateKind(q),
          }),
        ],
      ]),
    },
  ],
  recruiting_source: [
    {
      priority: 1,
      additional: false,
      match(question, context) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        if (
          /^(?:how did you (?:first )?(?:hear|learn) about (?:us|this (?:job|role|position|opportunity|internship)|our company|[a-z][a-z0-9 &'’.-]{1,70}(?: as an employer)?)|(?:tell us )?how you heard about [a-z][a-z0-9 &'’.-]{1,70}(?: and this job)?|where did you (?:hear about|find|see) (?:us|this (?:job|role|position|opportunity|internship))|(?:application|applicant|candidate|recruiting|referral) source|source)[?!:.]*$/.test(
            q,
          )
        )
          return {
            topic: "recruiting_source",
            field: "applicationData.aiNotes",
            kind: "source",
          };
        return null;
      },
    },
  ],
  identity: [
    {
      priority: 2,
      additional: false,
      match: rows([
        [
          /^(?:street )?address\s*(?:line\s*)?(?:2|two)[?:.]?$/,
          {
            ...personal("address", "addressData.line2"),
            profileOnly: true,
          },
        ],
      ]),
    },
    {
      priority: 5,
      additional: false,
      match: rows([
        [
          /^(?:legal name|full (?:legal )?name|your full name|what is your (?:full |legal )?name)[?:.]?$/,
          personal("name", "nameData.fullName"),
        ],
        [
          /^(?:e-?mail(?: address)?|what is your email address)[?:.]?$/,
          personal("contact", "contactData.email"),
        ],
        [
          /^(?:phone(?: number)?|mobile(?: phone)? number)[?:.]?$/,
          personal("contact", "contactData.phoneNumber"),
        ],
        [
          /^(?:street address|address line ?1)[?:.]?$/,
          personal("address", "addressData.line1"),
        ],
        [
          /^(?:city|current city|city of residence)[?:.]?$/,
          personal("address", "addressData.city"),
        ],
        [
          /^(?:(?:zip|postal)(?: code)?(?: ?\/ ?(?:zip|postal)(?: code)?)?|(?:what is )?the (?:zip|postal) code of your (?:primary |current )?(?:residence|home|address))[?:.]?$/,
          personal("address", "addressData.postalCode"),
        ],
        [
          /^(?:(?:what|which) country do you (?:currently )?(?:reside|live) in|country of residence)[?:.]?$/,
          personal("address", "addressData.country"),
        ],
        [
          /^(?:github(?: (?:url|link|profile))?|(?:if applicable, )?please provide a link to (?:your )?(?:relevant )?work samples \(e\.g\.?,? github\b[^)]*\))[?:.]?$/,
          personal("links", "websiteData.github"),
        ],
        [
          /^linkedin(?: (?:url|link|profile))?[?:.]?$/,
          personal("links", "websiteData.linkedin"),
        ],
      ]),
    },
    {
      // A request for the city, state and postal code a move would start from.
      priority: 12,
      additional: false,
      match(question) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        return /\b(?:tell us|provide|share|enter|list)\b[^?]*\bcity, state,? and (?:zip|postal)(?: code)?\b[^?]*\b(?:moving|relocating) from\b/.test(
          q,
        )
          ? {
              ...personal("address", "addressData.location"),
              includePostalCode: true,
              additional: true,
            }
          : null;
      },
    },
    {
      priority: 30,
      additional: true,
      match: rows([
        [
          /^(?:what is your |please (?:specify|provide|select|confirm|indicate) your )?(?:current )?(?:us |u\.s\. )?(?:employment )?(?:visa(?: \/ immigration)? (?:type|status)|immigration status|immigration \/ visa status)[?.:]?$/,
          personal("visa_status", "applicationData.visaStatus"),
        ],
        [
          /^(?:(?:what (?:is|are)|please (?:provide|specify|share|select|indicate)) (?:your )?)?(?:preferred |personal )?(?:gender )?pronouns(?: do you use)?[?.:]?$/,
          personal("pronouns", "applicationData.pronouns"),
        ],
      ]),
    },
    {
      priority: 45,
      additional: true,
      match: rows([
        [
          /^please (?:enter|provide|state) your full (?:legal )?name(?:,? as (?:it )?appears (?:on|in) [^?]{1,80})?[?:.]?$/,
          personal("name", "nameData.fullName"),
        ],
        [
          /^(?:signature|electronic signature|type (?:your )?full name (?:to sign|as (?:your )?(?:electronic )?signature))[?:.]?$/,
          personal("name", "nameData.fullName"),
        ],
        [
          /^(?:first name|given name|legal first name|first \(given\) name)[?:.]?$/,
          personal("name", "nameData.firstName"),
        ],
        [
          /^(?:middle name|legal middle name)[?:.]?$/,
          personal("name", "nameData.middleName"),
        ],
        [
          /^(?:last name|family name|surname|legal last name|last \(family\) name)[?:.]?$/,
          personal("name", "nameData.lastName"),
        ],
        [
          /^(?:preferred first name|preferred given name)[?:.]?$/,
          personal("name", "nameData.preferredFirstName"),
        ],
        [
          /^(?:preferred last name|preferred family name)[?:.]?$/,
          personal("name", "nameData.preferredLastName"),
        ],
        [
          /^(?:preferred name|preferred full name|what is your preferred name)[?:.]?$/,
          personal("name", "nameData.preferredFullName"),
        ],
        [
          /^(?:phone (?:device )?type|telephone type)[?:.]?$/,
          personal("contact", "contactData.phoneDeviceType"),
        ],
        [
          /^(?:phone country code|telephone country code|dial(?:ing)? code)[?:.]?$/,
          personal("contact", "contactData.phoneCountryCode"),
        ],
        [
          /^(?:current |your |full |current full )?(?:mailing |home |residential )?address[?:.]?$/,
          personal("address", "addressData.fullAddress"),
        ],
        [
          /^(?:state|province|state\s*\/\s*province|state or province|state of residence|(?:which|what) (?:u\.s\. )?state(?: or (?:canadian )?province)? do you (?:currently )?(?:reside|live) in)[?:.]?$/,
          personal("address", "addressData.state"),
        ],
        [
          /^(?:(?:what is )?your current location|current location|your location|location \(city\)|where are you (?:currently )?(?:located|based)|where do you (?:currently )?(?:live|reside)|current city and state|city(?:,| and) state(?: and country)?)[?:.]?$/,
          personal("address", "addressData.location"),
        ],
        [
          /^(?:current country|country)[?:.]?$/,
          personal("address", "addressData.country"),
        ],
        [
          /^(?:please (?:enter|provide|share) (?:a link to )?(?:your )?github(?: (?:url|link|profile)(?: url)?)?|github (?:url|link|profile) url)[?:.]?$/,
          personal("links", "websiteData.github"),
        ],
        [
          /^(?:please (?:enter|provide|share) (?:a link to )?(?:your )?linkedin(?: (?:url|link|profile)(?: url)?)?|linkedin (?:url|link|profile) url)[?:.]?$/,
          personal("links", "websiteData.linkedin"),
        ],
        [
          /^(?:please (?:enter|provide|share) (?:a link to )?(?:your )?)?(?:personal (?:website|portfolio)(?: url)?|portfolio(?: (?:url|link))?|website(?: url)?)[?:.]?$/,
          personal("links", "websiteData.personal"),
        ],
      ]),
    },
  ],
  sponsorship: [
    {
      priority: 3,
      additional: false,
      match(question, context) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        if (/\b(sponsor(?:ship|ing|ed)?|immigration support)\b/.test(q)) {
          // Do not treat current visa type, existing cases, employer policy or
          // combined authorization/clearance questions as a sponsorship boolean.
          const employment =
            /^(?:will|does|would) your employment (?:require|need) (?:(?:visa|immigration|employer) )?(?:sponsorship|immigration support)(?: (?:now|currently|in the future|now or in the future))?(?: (?:in|to work in) (?:the )?[a-z. ]+)?[?.:]?$/.test(
              q,
            );
          if (
            (employment || /\b(?:will|do|would) you\b/.test(q)) &&
            /\b(?:require|need)\b/.test(q) &&
            !/\b(?:without|not require|not need|type|which|explain|describe|already|currently sponsored|security clearance|legally authorized|eligible to work)\b|\band (?:a |an |be |have |hold |obtain |can |will |are |do |relocation)/.test(
              q,
            )
          )
            return {
              topic: "sponsorship",
              field: "employmentData.sponsorship",
              kind: "boolean",
            };
          return { topic: "sponsorship_detail", managed: false };
        }
        return null;
      },
    },
  ],
  work_authorization: [
    {
      // The direct United States question owns the recorded fact.
      priority: 4,
      additional: false,
      match: rows([
        [
          /^are you (?:legally )?authori[sz]ed to work in (?:the )?(?:united states(?: of america)?|usa|u\.s\.)[?.]?$/,
          {
            topic: "work_authorization",
            field: "employmentData.eligibilityUS",
            kind: "boolean",
          },
        ],
      ]),
    },
    {
      priority: 41,
      additional: true,
      match(question, context) {
        const q = questionText(question);
        if (
          /^(?:are you (?:currently )?(?:(?:legally|lawfully) )?(?:authori[sz]ed|eligible|permitted) to work(?: (?:in|within) .+)?|do you (?:currently )?have (?:the )?(?:legal )?(?:right|authorization) to work(?: in .+)?)[?.]?$/.test(
            q,
          ) &&
          !/\b(?:without|full[ -]time|part[ -]time|hours|restriction|unrestricted|unlimited|permanent|proof|documentation|citizen|clearance|any (?:employer|company)|and|or|but|unless|provided|if)\b/.test(
            q,
          )
        )
          return {
            topic: "work_authorization",
            field: "employmentData.eligibilityUS",
            kind: "boolean",
          };
        return null;
      },
    },
    {
      priority: 60,
      additional: false,
      match(question, context) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        if (
          /\b(?:authori[sz](?:ed|ation)|eligible|permitted|right) (?:to )?work\b|\bwork authori[sz]ation\b/.test(
            q,
          )
        )
          return { topic: "work_authorization_detail", managed: false };
        return null;
      },
    },
  ],
  work_preferences: [
    {
      priority: 10,
      additional: false,
      match(question, context) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        const workFact = classifyWorkFact(q);
        if (workFact) return { ...workFact, additional: true };
        return null;
      },
    },
    {
      priority: 11,
      additional: false,
      match(question, context) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        if (
          /\b(?:relatives?|family members?|familial|related to (?:anyone|someone)|personal relationship)\b/.test(
            q,
          )
        )
          return { topic: "relatives", managed: false };
        return null;
      },
    },
    {
      priority: 13,
      additional: false,
      match(question, context) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        if (/on.?site|in.?office|relocat|commut|\bhybrid\b/.test(q))
          return { topic: "work_location", managed: false };
        return null;
      },
    },
  ],
  availability: [
    {
      priority: 14,
      additional: true,
      match: rows([
        [
          /^(?:how many (?:working )?hours (?:per|a|each) week (?:are you (?:available|able) to work|can you (?:work|commit(?: to working)?)|would you be available to work)|how many hours (?:are you (?:available|able) to work|can you work) (?:per|a|each) week|(?:available )?(?:working )?hours per week|weekly (?:work )?availability \(hours\)|每周(?:可以|可|能)?工作(?:多少小时|时长))[?.:？：]?$/,
          {
            topic: "weekly_hours",
            field: "applicationData.weeklyHours",
            kind: "weekly-hours",
          },
        ],
        [
          /^(?:are you (?:available|able) to work|can you (?:work|commit to(?: working)?)) (?:at least )?(\d+(?:\.\d+)?) hours (?:per|a|each) week[?.:]?$/,
          (match) =>
            Number(match[1]) > 0 && Number(match[1]) <= 168
              ? {
                  topic: "weekly_hours",
                  field: "applicationData.weeklyHours",
                  kind: "weekly-hours-boolean",
                  requiredHours: Number(match[1]),
                }
              : null,
        ],
      ]),
    },
    {
      priority: 32,
      additional: true,
      match: rows([
        [
          /^(?:when (?:can|could|would|will) you (?:start(?: (?:a new job|working|work))?|begin(?: work)?)|when (?:are|will|would) you (?:be )?available (?:to (?:start|begin)(?: (?:work|working|employment|an internship))?|if an offer (?:was|is) accepted)|what date are you available to begin employment|if offered (?:a position|employment),? (?:when would you be available to start|how soon could you start(?: work)?)|(?:what(?: is|'s) |please (?:provide|indicate) )?your (?:earliest |anticipated |available |availability )?(?:available )?(?:start|starting) date|(?:earliest |available |availability )?(?:start|starting) date|please indicate the (?:specific )?date you anticipate you(?:'d| would) be available to start(?: a (?:full[- ]?time |part[- ]?time )?(?:internship|job|position|role))?)(?:\s*\([^)]*\))?[?.:]?$/,
          startDate,
        ],
        [
          /^availability(?:\s*\(month \/ day \/ year\))?[?.:]?$/,
          { ...startDate, dateControlOnly: true },
        ],
      ]),
    },
  ],
  disclosures: [
    {
      priority: 25,
      additional: true,
      match: rows([
        [
          /^(?:gender|(?:what is your|please (?:select|specify|indicate) your) gender)(?:\? (?:please )?note,? [^?]*)?[?:.]?$/,
          personal("demographic", "employmentData.gender"),
        ],
        [
          /^(?:(?:what is your|please (?:select|specify|indicate)(?: your)?) )?(?:race(?: ?\/ ?ethnicity| and ethnicity)?|ethnicity)(?: \(\*?please select [^)]*\))?[?:.]?$/,
          personal("demographic", "employmentData.ethnicity"),
        ],
        [
          /^which ethnicit(?:y|ies|y\(ies\)) do you identify with(?:\? please select all that apply)?[?:.]?$/,
          personal("demographic", "employmentData.ethnicity"),
        ],
      ]),
    },
    {
      priority: 42,
      additional: true,
      match: rows([
        [
          /^are you (?:(?:at least|over the age of) (\d{1,2})(?: years old| years of age)?|(?:(\d{1,2})(?: years old| years of age)? (?:or (?:older|above)|and over)))[?.]?$/,
          (match, q) => ({
            topic: "age_threshold",
            field: "employmentData.age",
            kind: "age",
            minimum: Number(q.match(/\d+/)[0]),
          }),
        ],
        [
          /^are you (?:under (?:the age of )?|younger than )(\d{1,2})(?: years old| years of age)?[?.]?$/,
          (match) => ({
            topic: "age_threshold",
            field: "employmentData.age",
            kind: "age",
            maximumExclusive: Number(match[1]),
          }),
        ],
        [
          /^(?:age|what is your age|how old are you)[?.:]?$/,
          { topic: "age", field: "employmentData.age", kind: "age" },
        ],
        [
          /^(?:(?:are you|do you identify as) hispanic(?: or |\s*\/\s*)latin[ox]|hispanic(?: or |\s*\/\s*)latin[ox])[?.:]?$/,
          {
            topic: "hispanic",
            field: "employmentData.hispanicOrLatino",
            kind: "demographic-boolean",
          },
        ],
      ]),
    },
    {
      priority: 61,
      additional: false,
      match(question, context) {
        const q = normalize(question).replace(/[\s*✱]+$/g, "");
        if (
          /\b(?:age|years old|years of age)\b/.test(q) &&
          /\b(?:are you|have you|will you)\b/.test(q)
        )
          return { topic: "age_condition", managed: false };
        return null;
      },
    },
  ],
  languages: [
    {
      priority: 27,
      additional: true,
      match: rows([
        [
          /^(?:english(?: language)? proficiency|what is your level of english(?: proficiency)?|(?:please )?indicate your proficiency (?:of|in) (?:the )?english(?: language)?)[?.:]?$/,
          {
            topic: "english_proficiency",
            field: "languageData.proficiency",
            kind: "language",
          },
        ],
        [
          /^(?:are you fluent in english|do you speak english fluently)[?.:]?$/,
          {
            topic: "english_fluent",
            field: "languageData.fluent",
            kind: "language",
          },
        ],
        [
          /^(?:if you were to join us for an? (?:technical |coding )?interview, )?(?:what is your |please (?:select|specify|provide) your )?(?:preferred|primary|first.choice) (?:interview |coding interview )?(?:programming|coding) language(?:\(s\))?(?: for (?:the |your )?(?:technical |coding )?interview| when answering [^?]* questions)?(?:\? you may interview in [^?]*)?[?.:]?$/,
          personal("interview_language", "applicationData.interviewLanguage"),
        ],
        [
          /^which (?:programming|coding) language (?:would you (?:prefer|like) to use|do you prefer)(?: (?:in|for) (?:the |your )?(?:technical |coding )?interview)?[?.:]?$/,
          personal("interview_language", "applicationData.interviewLanguage"),
        ],
      ]),
    },
  ],
  employment: [
    {
      priority: 28,
      additional: true,
      match: rows([
        [
          /^(?:have you (?:previously )?(?:completed|had|done) (?:at least )?(?:one |1 |an |a )?(?:prior |previous )?internships?(?: or have relevant full-time experience)?|do you have (?:any )?(?:prior |previous )?internship experience|did you previously work or are you currently working as an intern(?: or (?:a )?co-?op)?)[?.:]?$/,
          {
            topic: "internship_experience",
            field: "jobData.jobTitle",
            kind: "internship",
          },
        ],
        [
          /^(?:current or (?:most )?recent employer|(?:most )?recent employer|name of (?:your )?(?:current or (?:most )?recent|(?:most )?recent) employer)[?.:]?$/,
          {
            topic: "employment_recent",
            field: "jobData.company",
            jobField: "company",
            kind: "job",
          },
        ],
        [
          /^(?:current employer|current company|name of (?:your )?current employer)[?.:]?$/,
          {
            topic: "employment_current",
            field: "jobData.company",
            jobField: "company",
            kind: "job",
            currentOnly: true,
          },
        ],
        [
          /^(?:current job title|current position title)[?.:]?$/,
          {
            topic: "employment_current",
            field: "jobData.jobTitle",
            jobField: "jobTitle",
            kind: "job",
            currentOnly: true,
          },
        ],
      ]),
    },
  ],
  skills: [
    {
      priority: 29,
      additional: true,
      match: rows([
        [
          /^(?:which|what) (?:scripting|programming|coding)(?:\s*\/\s*(?:scripting|programming|coding))? languages (?:do you have experience (?:with|in)|are you (?:proficient|experienced) (?:in|with))[?.:]?$/,
          {
            topic: "programming_languages",
            field: "skillsData",
            kind: "skills",
            languagesOnly: true,
          },
        ],
        [
          /^(?:skills|technical skills|list (?:your )?(?:technical )?skills)[?.:]?$/,
          { topic: "skills", field: "skillsData", kind: "skills" },
        ],
      ]),
    },
  ],
  salary: [
    {
      priority: 40,
      additional: true,
      match(question, context) {
        const q = questionText(question);
        if (
          /\b(?:salary|compensation|pay|remuneration|hourly rate|wage)\b/.test(
            q,
          )
        ) {
          if (
            /\b(?:current|previous|past|last|history|paid|earned|earning|bonus|equity|stock|overtime|commission|benefits|comfortable|acceptable|accept|agree|meet|range of|between|at least)\b/.test(
              q,
            ) ||
            /\d/.test(q)
          )
            return { topic: "salary_detail", managed: false };
          const direct =
            /\b(?:expected|expectation|expectations|desired|target|requirement|requirements|preferred|minimum|maximum|currency)\b/.test(
              q,
            ) ||
            /^(?:annual (?:base |total )?|hourly |base )?(?:salary|compensation|pay|hourly rate)[?:.]?$/.test(
              q,
            );
          if (direct && q.length < 240) {
            const part = /\bcurrency\b/.test(q)
              ? "currency"
              : /\b(?:unit|period|frequency)\b/.test(q)
                ? "period"
                : /\bminimum\b/.test(q)
                  ? "minimum"
                  : /\bmaximum\b/.test(q)
                    ? "maximum"
                    : "expectation";
            return {
              topic: "salary",
              field: "applicationData.salaryPreference",
              kind: "salary",
              salaryPart: part,
            };
          }
          return { topic: "salary_detail", managed: false };
        }
        return null;
      },
    },
  ],
};
const recognizers = Object.entries(topics)
  .flatMap(([theme, rules]) => rules.map((rule) => ({ ...rule, theme })))
  .sort((a, b) => a.priority - b.priority);
export function classifyProfileQuestion(question, context = {}) {
  const disclosure = disclosureQuestion(question);
  if (disclosure)
    return { ...disclosure, theme: "disclosures", additional: true };
  for (const entry of recognizers) {
    const rule = entry.match(question, context);
    if (rule)
      return {
        ...rule,
        theme: entry.theme,
        ...(entry.additional ? { additional: true } : {}),
      };
  }
  return null;
}

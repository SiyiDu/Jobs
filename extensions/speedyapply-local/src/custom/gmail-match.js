import { oracleCareersTenantPosting, oracleJobRoute } from "./oracle-site.js";
import { signInScope } from "./sign-in-scope.js";

export function mailTarget(status) {
  if (!URL.canParse(status.documentUrl)) return null;
  const page = new URL(status.documentUrl);
  if (page.protocol !== "https:" || page.port || page.username || page.password)
    return null;
  if (
    status.phase === "account-verification" &&
    status.url === page.href &&
    /[.]myworkday(?:jobs|site)[.]com$/.test(page.hostname)
  ) {
    const scope = signInScope(page.href);
    return scope && { kind: "workday", scope };
  }
  if (status.phase !== "email-verification" || !status.verification)
    return null;
  const oracle = oracleJobRoute(page.href);
  if (
    oracle?.step.toLowerCase() === "email" &&
    status.verification.numeric &&
    status.verification.length === 6 &&
    (page.hostname === "careers.oracle.com" ||
      /^[\w-]+\.fa\.(?:[\w-]+\.)?oraclecloud\.com$/.test(page.hostname))
  ) {
    const posting = oracle.postingUrl;
    const host = new URL(oracleCareersTenantPosting(page) || posting).hostname;
    const tenant = /^([\w-]+)\.fa\.(?:[\w-]+\.)?oraclecloud\.com$/.exec(
      host,
    )?.[1];
    return { kind: "oracle", posting, tenant };
  }
  if (
    /^(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io$/.test(page.hostname) &&
    (/^\/[\w-]+\/jobs\/\d+\/?$/.test(page.pathname) ||
      (page.pathname === "/embed/job_app" &&
        /^\d+$/.test(page.searchParams.get("token") || ""))) &&
    status.verification.length === 8 &&
    !status.verification.numeric
  )
    return { kind: "greenhouse", posting: page.href };
  return null;
}

function parts(part) {
  if (part.filename || part.body?.attachmentId) return [];
  if (part.parts) return part.parts.flatMap(parts);
  if (
    !/^text\/(plain|html)$/i.test(part.mimeType) ||
    !part.body?.data ||
    part.body.data.length > 500000
  )
    return [];
  const binary = atob(part.body.data.replace(/-/g, "+").replace(/_/g, "/"));
  return [
    new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))),
  ];
}

function plain(body) {
  return body
    .replace(/<(script|style)\b[^>]*>[^]*?<\/\1>/gi, " ")
    .replace(/<\/?(?:p|div|br|td|tr|h\d|li)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/[ \t]+/g, " ");
}

function employerName(value) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\bcareers?(?:['’]s?)? (?:page|site)\s*$/i, "")
    .replace(
      /\b(?:incorporated|inc|llc|corp|corporation|ltd|limited|plc)\.?\s*$/i,
      "",
    );
}

function words(value) {
  return value.match(/[\p{L}\p{N}]+/gu) || [];
}

function name(value) {
  return words(employerName(value)).join("");
}

const hiringDepartment =
  /(?:^|\s+[-–—|:]\s*|\s+)(?:careers?|recruiting|recruitment|talent(?: acquisition)?|jobs|hiring|human resources?|hr|staffing)(?: team| department)?$/i;

function matchesOracleAlias(company, evidence) {
  if (!evidence) return false;
  const { domainLabel, brand, signedBrand, context } = evidence;
  const companyWords = words(employerName(company));
  const employer = companyWords.join("");
  const recruitingDomain = domainLabel.replace(
    /-(?:careers?|jobs|recruiting|recruitment)$/,
    "",
  );
  const initials = companyWords.map((word) => [...word][0]).join("");
  const phrase = " " + companyWords.join(" ") + " ";
  const hasEmployerText = context.some((line) => line.includes(phrase));
  const matchesInitials =
    domainLabel === initials &&
    (companyWords.length >= 3 ||
      (companyWords.length === 2 && brand === employer && hasEmployerText));
  const domainSupportsEmployer =
    (recruitingDomain !== domainLabel && name(recruitingDomain) === employer) ||
    matchesInitials;
  const domainName = name(domainLabel);
  // Require the full employer name as well as the domain alias. Match text
  // on word boundaries without depending on where the template puts the name.
  return (
    domainSupportsEmployer &&
    (!brand || brand === employer || brand === domainName) &&
    (!signedBrand || signedBrand === employer || signedBrand === domainName) &&
    (brand === employer || signedBrand === employer || hasEmployerText)
  );
}

function oraclePod(tenant) {
  return /^fa-([a-z0-9]+)-saasfaprod1$/.exec(tenant)?.[1] || tenant;
}

// The first external Gmail hop must come directly from the Oracle relay.
// Read only its adjacent signing and authenticated internal delivery hops.
function oracleMailPod(headers, auth, domain) {
  const signed = auth.split(";").some((field) => {
    const signer = field.match(/\bheader\.(?:i|d)=(?:[^\s@;]*@)?([\w.-]+)/)?.[1];
    return /^\s*dkim=pass\b/.test(field) && signer === domain;
  });
  if (!signed) return undefined;
  const received = headers
    .filter((field) => field.name.toLowerCase() === "received")
    .map((field) => field.value.trim().toLowerCase().replace(/\s+/g, " "));
  const firstExternal = received.findIndex((hop) => !hop.startsWith("by "));
  if (firstExternal < 0) return undefined;
  const [delivery, signing, submission] = received.slice(
    firstExternal,
    firstExternal + 3,
  );
  const relay = delivery.match(
    /^from (smtp\d+\.email\.[\w-]+\.ocs\.oracle(?:gov)?cloud\.com) \(\1\.? \[[\da-f:.]+\]\) by mx\.google\.com with esmtps\b/,
  )?.[1];
  if (
    !relay ||
    !signing?.startsWith(`from dkim-sign.oraclecloud.com by ${relay} (`)
  )
    return undefined;
  const source = submission?.match(
    /^from ([a-z0-9]+)-[a-z\d]+\.\1\d+\.mdt[a-z\d]+prd\.oraclevcn\.com \(nlb-outbound-smtp\.mta\.email\.oraclevcn\.com \[[\da-f:.]+\]\) by ([\w.-]+) \(oracle communications messaging server .+?\) with esmtpsa\b/,
  );
  return source?.[2] === relay ? source[1] : undefined;
}

function activation(body) {
  const links = new Set();
  for (const [raw] of body.matchAll(/https:\/\/[^\s"'<>]+/gi)) {
    if (!URL.canParse(raw)) continue;
    const url = new URL(raw);
    // Workday appends the destination posting as ?redirect=... . Activate
    // only, never follow a destination embedded in the message.
    if (
      url.search &&
      [...url.searchParams.keys()].every(
        (key) => key.toLowerCase() === "redirect",
      )
    )
      url.search = "";
    if (
      url.search ||
      url.hash ||
      url.port ||
      url.username ||
      url.password ||
      !/\.myworkday(?:jobs|site)\.com$/.test(url.hostname) ||
      !/^\/(?:[a-z]{2}-[a-z]{2}\/)?(?:recruiting\/[\w-]+\/)?[\w.-]+\/activate\/[\w.~-]+\/?$/i.test(
        url.pathname,
      ) ||
      !signInScope(url.href)
    )
      continue;
    links.add(url.href);
  }
  if (links.size !== 1) return null;
  const link = [...links][0];
  return { kind: "workday", scope: signInScope(link), link };
}

function codeFrom(body, numeric) {
  const codes = new Set();
  let previous = "";
  for (let line of body.split(/\r?\n/)) {
    line = line.trim();
    if (!line) continue;
    if (numeric) {
      // Six digits can also be a requisition number, even in a code email.
      const cue = /\b(?:code|pin|passcode)\b/i;
      if (cue.test(previous) && /^\d{6}[.]?$/.test(line))
        codes.add(line.slice(0, 6));
      for (const [, value] of line.matchAll(
        /\b(?:code|pin|passcode)\b(?:\s+to confirm your identity on [^:\n]{1,100} careers? site)?\s*(?:is\s*)?[:：-]?\s*(\d{6})\b/gi,
      ))
        codes.add(value);
    } else {
      const inline = line.match(
        /\b(?:security )?code\b\s*(?:is\s*)?[:：-]?\s*([a-z0-9]{8})[.]?$/i,
      );
      if (inline) codes.add(inline[1]);
      else if (/\bcode\b/i.test(previous) && /^[a-z0-9]{8}$/i.test(line))
        codes.add(line);
    }
    previous = line;
  }
  return codes.size === 1 ? [...codes][0] : "";
}

// Trust only the receiving service's first authentication result. Never use
// a display name, arbitrary quoted link or a six-digit number alone.
function parse(message, address) {
  const { headers } = message.payload;
  const header = (key) =>
    headers.find((field) => field.name.toLowerCase() === key)?.value?.trim() ||
    "";
  const from = header("from").toLowerCase();
  const domain = /@([\w.-]+)>?$/.exec(from)?.[1];
  const auth = header("authentication-results").toLowerCase();
  const date = Number(message.internalDate);
  if (
    !Number.isFinite(date) ||
    date > Date.now() + 5000 ||
    message.labelIds?.some((id) =>
      ["TRASH", "SPAM", "SENT", "DRAFT"].includes(id),
    ) ||
    !domain ||
    !/^mx\.google\.com;/.test(auth) ||
    !auth.split(";").some((field) => {
      const signed = field.match(/\bheader\.from=([\w.-]+)/)?.[1];
      return (
        /^\s*dmarc=pass\b/.test(field) &&
        (signed === domain ||
          (/^[\w-]+\.(?:com|net|org)$/.test(signed || "") &&
            domain.endsWith("." + signed)))
      );
    }) ||
    header("delivered-to").toLowerCase() !== address
  )
    return null;
  const subject = header("subject").replace(/\s+/g, " ");
  const body = parts(message.payload).join("\n");
  if (/^verify your candidate account[.!]?$/i.test(subject)) {
    const target = activation(body);
    if (
      !target ||
      (!/(^|\.)workday\.com$/.test(domain) &&
        target.scope !== "workday:" + domain.split(".").at(-2))
    )
      return null;
    return target;
  }
  const greenhouse = /^security code for your application to (.+)$/i.exec(
    subject,
  );
  if (greenhouse && /(^|\.)greenhouse-mail\.io$/.test(domain))
    return {
      kind: "greenhouse",
      company: name(greenhouse[1]),
      code: codeFrom(plain(body), false),
    };
  const application =
    /^action needed regarding your (.+?) application[.!]?$/i.exec(subject);
  if (
    !application &&
    !/\b(?:confirm your identity|your oracle identity verification)\b/i.test(
      subject,
    )
  )
    return null;
  const workflow =
    /^workflow\.(?:mail\.[\w-]+\.cloud\.oracle\.com|email\.[\w-]+\.ocs\.oraclecloud\.com)$/.test(
      domain,
    );
  const sender = from.includes("<")
    ? from.split("<")[0].trim().replace(/^"|"$/g, "")
    : "";
  // Only use an exact mailbox on a verified Oracle workflow domain. Some
  // tenants send the standard template with no employer name at all.
  const tenant = workflow
    ? /^(?:[^<>]*<)?([a-z0-9-]+)\.fa\.sender@[^<>@\s]+>?$/.exec(from)?.[1]
    : undefined;
  const text = plain(body);
  if (
    application &&
    (!/\bconfirm your identity\b/i.test(text) ||
      !/\bone[- ]time pass\s*code\b/i.test(text))
  )
    return null;
  const pod = oracleMailPod(headers, auth, domain);
  if (pod) {
    if (tenant && oraclePod(tenant) !== pod) return null;
    return { kind: "oracle", pod, code: codeFrom(text, true) };
  }

  const brand = name(
    sender
      .replace(/^talent acquisition\s+[-–—|:]\s*/i, "")
      .replace(hiringDepartment, ""),
  );
  if (application && (!brand || name(application[1]) !== brand))
    return null;
  // The employer and department must share a line. A standalone department
  // such as "Recruiting Team" provides no employer name.
  const signature = text.match(
    /^[ \t]*([^\r\n]{2,80}?)[ \t]+(?:talent acquisition|recruiting|talent|human resources?|hr) (?:team|department)[.]?[ \t]*$/im,
  )?.[1];
  const signedBrand =
    tenant && /^candidate experience site$/i.test(signature?.trim() || "")
      ? ""
      : name(signature || "");
  const domainLabel = domain.split(".").at(-2) || "";
  let company = workflow ? brand || signedBrand : name(domainLabel);
  if (!company && !tenant) return null;
  if (signedBrand && brand === company && signedBrand !== company) {
    if (workflow) return null;
    company = "";
  } else if (
    !workflow &&
    brand &&
    brand !== company &&
    signedBrand !== company
  ) {
    // A branded domain can include a business suffix. Only use the shorter
    // name when both the sender and the recruiting signature agree on it.
    const senderBrand = name(
      sender.replace(/[\s_-]+(?:fusion[\s_-]+)?notifications?$/i, ""),
    );
    company =
      signedBrand &&
      senderBrand === signedBrand &&
      ["service", "services", "group"].some(
        (suffix) => company === signedBrand + suffix,
      )
        ? signedBrand
        : "";
  }
  const oracleAlias = workflow
    ? null
    : {
        domainLabel,
        brand,
        signedBrand,
        context: [subject, text].map(
          (value) =>
            " " + words(value.normalize("NFKC").toLowerCase()).join(" ") + " ",
        ),
      };
  return {
    kind: "oracle",
    company,
    code: codeFrom(text, true),
    oracleAlias,
    tenant,
  };
}

export function matchMail(waits, messages, address) {
  const pairs = new Map();
  for (const message of new Map(
    messages.filter(Boolean).map((m) => [m.id, m]),
  ).values()) {
    let parsed;
    try {
      parsed = parse(message, address);
    } catch {
      continue;
    }
    if (!parsed) continue;
    const { oracleAlias, tenant, pod, ...result } = parsed;
    const candidates = waits.filter((wait) => {
      if (
        wait.kind !== result.kind ||
        Number(message.internalDate) < wait.since ||
        (tenant && wait.tenant !== tenant)
      )
        return false;
      if (wait.kind === "workday") return wait.scope === result.scope;
      if (pod) return oraclePod(wait.tenant) === pod;
      return (
        (tenant && !result.company) ||
        (result.company && name(wait.company) === result.company) ||
        matchesOracleAlias(wait.company, oracleAlias)
      );
    });
    for (const wait of candidates) {
      const unique =
        candidates.length === 1 &&
        !pairs.has(wait) &&
        (result.code || result.link);
      pairs.set(wait, unique ? { ...result, id: message.id } : null);
    }
  }
  return pairs;
}

export interface CanonicalCsvField {
  key: string;
  label: string;
  required?: boolean;
  description: string;
}

export const CANONICAL_CSV_FIELDS: CanonicalCsvField[] = [
  { key: 'email', label: 'Email', required: true, description: 'Primary contact or billing email' },
  { key: 'mrr', label: 'MRR', required: true, description: 'Monthly recurring revenue (>= 0)' },
  { key: 'signup_date', label: 'Signup Date', required: true, description: 'ISO 8601 or YYYY-MM-DD' },
  { key: 'company_name', label: 'Company / Customer Name', description: 'Account or organization name' },
  { key: 'customer_id', label: 'Customer ID', description: 'Unique account identifier' },
  { key: 'plan', label: 'Subscription Plan', description: 'Starter, Growth, Pro, or Enterprise' },
  { key: 'last_activity_date', label: 'Last Activity / Login Date', description: 'Most recent active date' },
  { key: 'last_login_days_ago', label: 'Days Since Last Login', description: 'Numeric days inactive' },
  { key: 'active_users_7d', label: 'Active Users (7d)', description: 'Active seats in past 7 days' },
  { key: 'usage_score_percent', label: 'Usage Score (%)', description: 'Feature adoption percentage (0-100)' },
  { key: 'open_support_tickets', label: 'Open Support Tickets', description: 'Unresolved ticket count' },
  { key: 'payment_status', label: 'Payment Status', description: 'Current, Retried, Failed, or Disputed' },
  { key: 'renewal_date', label: 'Renewal Date', description: 'Next billing renewal date' },
  { key: 'risk_score', label: 'Risk Score', description: 'Optional pre-computed score (0-100)' },
  { key: 'risk_reason', label: 'Risk Reason', description: 'Qualitative risk driver' },
  { key: 'recommended_action', label: 'Recommended Action', description: 'Retention playbook action' },
  { key: 'account_owner', label: 'Account Owner', description: 'Assigned CSM or founder' },
  { key: 'phone', label: 'Phone / WhatsApp', description: 'Customer phone number' },
  { key: 'nps_score', label: 'NPS Score', description: 'Customer satisfaction (0-10)' }
];

export interface ParsedCsvInspection {
  delimiter: string;
  rawHeaders: string[];
  previewRows: Record<string, string>[];
  totalRows: number;
  initialMapping: Record<string, string>;
}

export function detectCsvDelimiter(headerLine: string): string {
  const commaCount = (headerLine.match(/,/g) || []).length;
  const semiCount = (headerLine.match(/;/g) || []).length;
  const tabCount = (headerLine.match(/\t/g) || []).length;
  const pipeCount = (headerLine.match(/\|/g) || []).length;

  let delimiter = ',';
  if (semiCount > commaCount && semiCount > tabCount && semiCount > pipeCount) delimiter = ';';
  else if (tabCount > commaCount && tabCount > semiCount && tabCount > pipeCount) delimiter = '\t';
  else if (pipeCount > commaCount && pipeCount > semiCount && pipeCount > tabCount) delimiter = '|';
  return delimiter;
}

export function parseCsvLine(line: string, delimiter: string): string[] {
  const vals: string[] = [];
  let inQuote = false;
  let curVal = '';
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' || char === "'") {
      if (inQuote && line[i + 1] === char) {
        curVal += char;
        i++;
      } else {
        inQuote = !inQuote;
      }
    } else if (char === delimiter && !inQuote) {
      vals.push(curVal.trim().replace(/^["']|["']$/g, ''));
      curVal = '';
    } else {
      curVal += char;
    }
  }
  vals.push(curVal.trim().replace(/^["']|["']$/g, ''));
  return vals;
}

export function autoMapCsvHeaders(rawHeaders: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};

  for (const rawHeader of rawHeaders) {
    const clean = rawHeader.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!clean) continue;

    if (['customerid', 'id', 'custid', 'accountid', 'clientid', 'uid', 'userid', 'stripeid'].includes(clean) && !mapping.customer_id) {
      mapping.customer_id = rawHeader;
    } else if (['companyname', 'customername', 'name', 'company', 'accountname', 'account', 'client', 'organization'].includes(clean) && !mapping.company_name) {
      mapping.company_name = rawHeader;
    } else if (['email', 'workemail', 'contactemail', 'primaryemail', 'useremail', 'billingemail', 'mail', 'emailaddress', 'loginemail'].includes(clean) && !mapping.email) {
      mapping.email = rawHeader;
    } else if (['phone', 'phonenumber', 'mobile', 'cell', 'telephone', 'contactnumber', 'tel', 'whatsapp'].includes(clean) && !mapping.phone) {
      mapping.phone = rawHeader;
    } else if (['mrr', 'monthlyrevenue', 'monthlyrecurringrevenue', 'revenue', 'arr', 'amount', 'monthlyamount', 'billingamount', 'spend', 'price', 'subscriptionfee', 'recurring', 'value', 'fee'].includes(clean) && !mapping.mrr) {
      mapping.mrr = rawHeader;
    } else if (['signupdate', 'startdate', 'customersince', 'createdat', 'creationdate', 'joined', 'joinedat', 'joineddate', 'date', 'registrationdate', 'created', 'since', 'onboardingdate'].includes(clean) && !mapping.signup_date) {
      mapping.signup_date = rawHeader;
    } else if (['plan', 'tier', 'package', 'subscriptiontier', 'planname', 'subscription'].includes(clean) && !mapping.plan) {
      mapping.plan = rawHeader;
    } else if (['lastactivitydate', 'lastactivedate', 'lastactive', 'lastactivity', 'lastseen', 'lastlogin', 'lastlogindate', 'lastpurchasedate'].includes(clean) && !mapping.last_activity_date) {
      mapping.last_activity_date = rawHeader;
    } else if (['lastlogindays', 'lastlogindaysago', 'inactivedays', 'daysinactive', 'daysagologgedin'].includes(clean) && !mapping.last_login_days_ago) {
      mapping.last_login_days_ago = rawHeader;
    } else if (['activeusers7d', 'activeusers', 'activeseats', 'seatsactive', 'seats'].includes(clean) && !mapping.active_users_7d) {
      mapping.active_users_7d = rawHeader;
    } else if (['usagescore', 'usagescorepercent', 'usagepercent', 'usagetrend', 'healthscore'].includes(clean) && !mapping.usage_score_percent) {
      mapping.usage_score_percent = rawHeader;
    } else if (['opensupporttickets', 'supporttickets', 'supporttickets30d', 'tickets', 'opentickets', 'openticketscount', 'ticketslast30days'].includes(clean) && !mapping.open_support_tickets) {
      mapping.open_support_tickets = rawHeader;
    } else if (['paymentstatus', 'billingstatus', 'invoice_status', 'invoicestatus'].includes(clean) && !mapping.payment_status) {
      mapping.payment_status = rawHeader;
    } else if (['renewaldate', 'nextrenewal', 'renewal', 'nextbillingdate'].includes(clean) && !mapping.renewal_date) {
      mapping.renewal_date = rawHeader;
    } else if (['riskscore', 'churnscore'].includes(clean) && !mapping.risk_score) {
      mapping.risk_score = rawHeader;
    } else if (['riskreason', 'churnreason', 'reason', 'primaryriskdriver'].includes(clean) && !mapping.risk_reason) {
      mapping.risk_reason = rawHeader;
    } else if (['recommendedaction', 'action', 'playbook'].includes(clean) && !mapping.recommended_action) {
      mapping.recommended_action = rawHeader;
    } else if (['accountowner', 'owner', 'csm', 'assignedto'].includes(clean) && !mapping.account_owner) {
      mapping.account_owner = rawHeader;
    } else if (['nps', 'npsscore', 'satisfaction', 'csat'].includes(clean) && !mapping.nps_score) {
      mapping.nps_score = rawHeader;
    }
  }

  return mapping;
}

export function inspectCsvText(csvText: string): ParsedCsvInspection {
  const cleanCsv = csvText
    .replace(/^[\uFEFF\uFFFE]/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const lines = cleanCsv.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return { delimiter: ',', rawHeaders: [], previewRows: [], totalRows: 0, initialMapping: {} };
  }

  const delimiter = detectCsvDelimiter(lines[0]);
  const rawHeaders = parseCsvLine(lines[0], delimiter).map((h) => h.trim()).filter(Boolean);
  const initialMapping = autoMapCsvHeaders(rawHeaders);

  const previewRows: Record<string, string>[] = [];
  const maxPreview = Math.min(6, lines.length);
  for (let i = 1; i < maxPreview; i++) {
    const vals = parseCsvLine(lines[i], delimiter);
    if (vals.every((v) => !v.trim())) continue;
    const rowObj: Record<string, string> = {};
    rawHeaders.forEach((h, idx) => {
      rowObj[h] = vals[idx] !== undefined ? vals[idx] : '';
    });
    previewRows.push(rowObj);
  }

  return {
    delimiter,
    rawHeaders,
    previewRows,
    totalRows: Math.max(0, lines.length - 1),
    initialMapping
  };
}

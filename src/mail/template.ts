/** The words and the look of the three emails with a one-time link. The plain text and the HTML come from the same words. */

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Makes text safe between tags and inside a quoted attribute. Everything that varies in an email goes through it. */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (character) => ENTITIES[character]!);

interface Letter {
  title: string;
  /** At most two sentences. */
  body: string;
  action: string;
  link: string;
  /** How long the link works. */
  expiry: string;
}
interface Content { subject: string; text: string; html: string }

const FOOTER = "Heimdall Security · If you did not expect this email, you can safely ignore it.";
const SANS = "font-family:'Plus Jakarta Sans','Segoe UI',Helvetica,Arial,sans-serif";
const SERIF = "font-family:'Instrument Serif',Georgia,'Times New Roman',serif";
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

const cell = (width: number, height: number, color?: string, more = "") =>
  `<td${more} width="${width}" height="${height}"${color ? ` bgcolor="${color}"` : ""} style="width:${width}px;height:${height}px;${color ? `background-color:${color};border-radius:1px;` : ""}font-size:0;line-height:0">&nbsp;</td>`;
const GOLD = "#E5B45C";
/** A gold-edged shield with an H, made of table cells: Gmail removes SVG, and many programs hide pictures. */
const SHIELD = `<table ${TABLE} aria-hidden="true"><tr><td width="30" height="34" align="center" valign="top" bgcolor="#C89B4B" style="width:30px;height:34px;padding:2px;box-sizing:border-box;background-color:#C89B4B;border-radius:5px 5px 15px 15px;font-size:0;line-height:0">
<table ${TABLE} width="26"><tr><td height="30" align="center" valign="top" bgcolor="#0E1018" style="height:30px;padding-top:7px;box-sizing:border-box;background-color:#0E1018;border-radius:3px 3px 13px 13px;font-size:0;line-height:0">
<table ${TABLE}><tr>${cell(3, 14, GOLD, ' rowspan="3"')}${cell(6, 6)}${cell(3, 14, GOLD, ' rowspan="3"')}</tr><tr>${cell(6, 2, GOLD)}</tr><tr>${cell(6, 6)}</tr></table>
</td></tr></table>
</td></tr></table>`;

/** Tables and inline styles only, because that is what every mail program draws. It loads nothing from the network. */
function page(letter: Letter): string {
  const [title, body, action, link, expiry] = [letter.title, letter.body, letter.action, letter.link, letter.expiry].map(escapeHtml) as [string, string, string, string, string];
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${title}</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F2EB">
<div style="display:none;max-height:0;overflow:hidden">${body}</div>
<table ${TABLE} width="100%" bgcolor="#F5F2EB" style="background-color:#F5F2EB"><tr><td align="center" style="padding:40px 16px">
<!--[if mso]><table ${TABLE} width="520"><tr><td><![endif]-->
<table ${TABLE} width="100%" style="max-width:520px;margin:0 auto">
<tr><td bgcolor="#FFFFFF" style="background-color:#FFFFFF;border:1px solid #E4E0D8;border-top:3px solid #C89B4B;border-radius:16px;padding:32px 32px 36px">
<table ${TABLE}><tr><td style="padding-right:12px">${SHIELD}</td><td style="${SERIF};font-size:27px;line-height:34px;color:#0E1018">Heimdall</td></tr></table>
<h1 style="margin:32px 0 12px;${SANS};font-size:25px;line-height:32px;font-weight:700;color:#0E1018;word-break:break-word">${title}</h1>
<p style="margin:0 0 28px;${SANS};font-size:15px;line-height:24px;color:#3F4352;word-break:break-word">${body}</p>
<table ${TABLE}><tr><td align="center" bgcolor="#0E1018" style="background-color:#0E1018;background-image:linear-gradient(100deg,#0E1018 50%,#85601F);border-radius:999px"><a href="${link}" target="_blank" style="display:inline-block;padding:14px 30px;${SANS};font-size:15px;line-height:20px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:999px">${action}</a></td></tr></table>
<p style="margin:20px 0 0;${SANS};font-size:14px;line-height:21px;color:#5F6373">${expiry}</p>
<p style="margin:28px 0 0;padding-top:20px;border-top:1px solid #E4E0D8;${SANS};font-size:14px;line-height:21px;color:#5F6373">If the button does not work, copy this link into your browser:<br><a href="${link}" target="_blank" style="color:#7A5A1E;word-break:break-all">${link}</a></p>
</td></tr>
<tr><td align="center" style="padding:24px 24px 0;${SANS};font-size:14px;line-height:21px;color:#5F6373">${FOOTER}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
}

const email = (subject: string, letter: Letter): Content => ({
  subject,
  text: `${letter.body}\n\n${letter.action}:\n${letter.link}\n\n${letter.expiry}\n\n${FOOTER}`,
  html: page(letter),
});

export const invitationEmail = (company: string, link: string) => email(`You are invited to join ${company}`, {
  title: `Join ${company}`,
  body: `You have been invited to the ${company} workspace on Heimdall. Accept to set up your access.`,
  action: "Accept Invitation", link, expiry: "This link works once, for 7 days.",
});

/** Leaves out the name, because a stranger could have typed it together with someone else's address. */
export const confirmationEmail = (link: string) => email("Confirm your email address", {
  title: "Confirm your email address",
  body: "You are one step away from your Heimdall workspace. Open the link and enter your password to finish signing up.",
  action: "Confirm Email", link, expiry: "This link works once, for 24 hours.",
});

export const passwordResetEmail = (link: string) => email("Reset your password", {
  title: "Reset your password",
  body: "We received a request to reset the password of your Heimdall account. Your current password works until you choose a new one.",
  action: "Reset Password", link, expiry: "This link works once, for 30 minutes.",
});

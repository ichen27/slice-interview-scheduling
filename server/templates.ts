// The emails the app drafts. Each is a template an admin can edit; a coordinator edits and
// approves every draft made from one before anything is sent. The thread's reference code is
// added to the end of every body, so a reply can be matched to its thread.

export type TemplateKind =
  | "outreach"
  | "follow_up"
  | "offer"
  | "confirmation"
  | "ask_windows"
  | "ask_time_zone"
  | "cancelled";

export interface Template {
  subject: string;
  body: string;
}

export const TEMPLATE_LABELS: Record<TemplateKind, string> = {
  outreach: "Outreach: we would like to interview you",
  follow_up: "Follow-up: no reply yet",
  offer: "Slot offer: up to three options",
  confirmation: "Confirmation: the interview is booked",
  ask_windows: "Asking for times that work",
  ask_time_zone: "Asking for the time zone",
  cancelled: "Cancellation: the interview was cancelled",
};

export const DEFAULT_TEMPLATES: Record<TemplateKind, Template> = {
  outreach: {
    subject: "Interview for {{role}}: finding a time",
    body: `Hi {{candidateFirstName}},

We would like to invite you to a {{stage}} interview for the {{role}} role. It is a {{minutes}}-minute {{format}} interview with {{panel}}.

Could you reply with a few days and times that work for you over the next two weeks, and the time zone you are in?

Thank you,
{{coordinatorName}}`,
  },
  follow_up: {
    subject: "Re: Interview for {{role}}: finding a time",
    body: `Hi {{candidateFirstName}},

I am following up on the {{stage}} interview for the {{role}} role. If you are still interested, reply with a few days and times that work for you and your time zone, and I will find a slot.

Thank you,
{{coordinatorName}}`,
  },
  offer: {
    subject: "Re: Interview for {{role}}: times to choose from",
    body: `Hi {{candidateFirstName}},

Thank you for your reply. Here are the times we can offer for your {{minutes}}-minute {{format}} interview:

{{slots}}

Reply with the number of the one that suits you, and I will send the invitation. If none of them work, tell me which other times do.

Thank you,
{{coordinatorName}}`,
  },
  confirmation: {
    subject: "Re: Interview for {{role}}: confirmed",
    body: `Hi {{candidateFirstName}},

Your {{stage}} interview for the {{role}} role is confirmed:

{{slot}}

It is a {{minutes}}-minute {{format}} interview with {{panel}}. A calendar invitation is on its way.

Thank you,
{{coordinatorName}}`,
  },
  ask_windows: {
    subject: "Re: Interview for {{role}}: which times work?",
    body: `Hi {{candidateFirstName}},

Thank you for your reply. To find a slot for your {{stage}} interview, could you tell me a few days and times that work for you over the next two weeks, and your time zone?

Thank you,
{{coordinatorName}}`,
  },
  ask_time_zone: {
    subject: "Re: Interview for {{role}}: which time zone?",
    body: `Hi {{candidateFirstName}},

Thank you for the times. So that I offer the right slots, which time zone are you in (for example, a city near you)?

Thank you,
{{coordinatorName}}`,
  },
  cancelled: {
    subject: "Re: Interview for {{role}}: cancelled",
    body: `Hi {{candidateFirstName}},

Your {{stage}} interview on {{slot}} has been cancelled. I will be in touch about what happens next.

Thank you,
{{coordinatorName}}`,
  },
};

export const TEMPLATE_KINDS = Object.keys(DEFAULT_TEMPLATES) as TemplateKind[];
export const TEMPLATE_FIELDS = [
  "candidateName",
  "candidateFirstName",
  "role",
  "stage",
  "minutes",
  "format",
  "panel",
  "slots",
  "slot",
  "coordinatorName",
];

/** A list of names as a sentence says it: "A", "A and B", "A, B and C". */
export function listed(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * A template with its fields filled in, and the thread's reference code at the end of the
 * body. A field the template names that is not known is left as it is, so a coordinator sees it.
 */
export function render(template: Template, fields: Readonly<Record<string, string>>, ref: string): Template {
  const fill = (words: string) =>
    words.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => (Object.hasOwn(fields, name) ? fields[name] : whole));
  return { subject: fill(template.subject).slice(0, 200), body: `${fill(template.body).trim()}\n\nRef ${ref}` };
}

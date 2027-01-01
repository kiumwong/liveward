// Whether a website idea asks visitors to send something (docs/V0.6-forms.md).
// Section-based Create has no form section, so such an idea is created as a
// whole page, where the model may write a form. A wrong guess costs only
// section editing for that website: the model still decides about the form.
const ASKS =
  /\brsvps?\b|\bforms?\b(?!\s+(?:of|a|an|the|part|and function)\b)|\bsign[- ]?ups?\b|\bsign up\b|\bwait(?:ing)?[- ]?list\b|\bmailing list\b|\bnewsletter\b|\b(?:enquir|inquir)(?:y|ies|e)\b|\bquestionnaire\b|\bsurvey\b|\b(?:booking|reservation|appointment|quote|callback|call-back) requests?\b|\brequest (?:a |an )?(?:booking|reservation|appointment|quote|callback|call-back)\b|\b(?:visitors|guests|customers|clients|people|parents|members|students)\s+(?:can|could|should|to)\s+(?:send|ask|request|register|reserve|book|order|apply|submit|reply)\b|表单|表單|报名|報名|预约|預約|留言|询价|詢價|问卷|問卷|回执|回執|登记|登記/i;
const REFUSED =
  /\b(?:no|without(?: an?| any)?|don[’']?t (?:add|include|want|need)(?: an?| any)?|not? need(?: an?| any)?)\s+(?:[a-z-]+\s+){0,2}(?:forms?|rsvps?|sign[- ]?ups?|newsletter)\b|(?:不要|不需要|无需|無需)[^。，,.]{0,6}(?:表单|表單|留言|报名|報名|预约|預約)/gi;

export const asksForForm = (idea) =>
  typeof idea === "string" && ASKS.test(idea.replace(REFUSED, " "));

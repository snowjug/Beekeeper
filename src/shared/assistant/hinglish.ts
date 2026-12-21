/**
 * Romanised Hindi words that are not English words. One of them makes a Latin-script utterance Hinglish for the command pipeline (`detectLocale`: a text in Latin script is Hindi for it with one of them, and English
 * without), and for the assistant bar, which must read a request to stop as the commands do (`isStopRequest`: "stop zara" and "quit hai" are stops in Hinglish, and "stop" with no such word is English, and a stop
 * only as it is). Ambiguous words (do, me, band, kam, to ...) are deliberately not here. One list for the two, so that the bar cannot be told fewer of them than the commands know.
 */
export const HINGLISH_MARKERS: readonly string[] = (
  'kya kyun kyon kaise kaisa kaisi kitna kitne kitni kab kahan kaun hai hain hoga hogi honge tha thi ' +
  'ka ki ke ko mein mujhe mujhko mera meri mere aap tum abhi aaj kal parso subah shaam raat dopahar ' +
  'baje karo kar kardo karna kijiye kijiyega batao bata bataiye dikhao dikha dikhaiye kholo khol kholiye ' +
  'badhao badha ghatao ghata laga lagao lagana lagado chalao chala chalu shuru ruko roko hatao mitao ' +
  'sunao likho dhundo khojo liye aur nahi nahin bhi toh wala wali wale mausam samay tareekh ' +
  'ghanta ghante minat awaz awaaz barish baarish garmi thand lo haan theek thik bilkul zaroor dobara ' +
  'zara thoda sab sabhi bahut bohot dijiye dena dedo chup yaad dilao dilana badlo bandh kholna'
).split(' ');

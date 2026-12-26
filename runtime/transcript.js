export {parseTranscript} from "../public/js/transcriptParser.js";

const DEFAULT_SELF = ["访谈人", "访谈者"];

export function talkRatio(parsed, opts = {}) {
  const selfNames = (opts.selfNames || DEFAULT_SELF).map((n) => String(n).toLowerCase());
  const speakers = parsed?.speakers || [];
  const total = parsed?.totalChars || 0;
  const bySpeaker = speakers.map((sp) => {
    const isSelf = sp.aliases.some((a) => selfNames.includes(String(a).toLowerCase())) || /访谈人/i.test(sp.name);
    return { name: sp.name, chars: sp.chars, share: sp.share, isSelf };
  });
  const self = bySpeaker.find((s) => s.isSelf) || null;
  const selfChars = self ? self.chars : 0;
  const otherChars = total - selfChars;
  const selfShare = total ? Math.round((selfChars / total) * 10000) / 10000 : 0;
  const otherShare = total ? Math.round((1 - selfShare) * 10000) / 10000 : 0;
  return {
    selfLabel: self ? self.name : null,
    selfChars,
    otherChars,
    selfShare,
    otherShare,
    bySpeaker,
    selfDetected: Boolean(self),
  };
}

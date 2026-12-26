import {speakerMatch} from "./speaker-match.js";
export function utteranceAttribution(row,segment,match=speakerMatch) {
  return !!segment?.speaker && match(row.speaker||segment.speaker,segment);
}
export function utteranceClassification(table,row,anchors,verified,match=speakerMatch) {
  const attributed = anchors.filter(s=>utteranceAttribution(row,s,match));
  const hypothesis = table==="judgments" || Boolean(row.local_only);
  const expected = table==="actions" ? "action" : verified ? "event" : hypothesis ? "hypothesis" : attributed.length ? "utterance" : "hypothesis";
  const review=row.speechCheck;

  const reviewed=review && attributed.some(s=>s.index===review.segmentIndex && s.speaker===review.speaker && s.timecode===review.timecode && s.text===review.text);
  return {assertionKind:expected,utteranceState:reviewed?"reviewed":attributed.length?"anchored":anchors.length?"mismatch":"unlocated"};
}

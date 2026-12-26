export function speakerTurns(segments) {
  const groups = new Map();
  let turn = null;
  for (const [index, segment] of segments.entries()) {
    const name = segment.speaker;
    if (!name) { turn = null; continue; }
    if (!groups.has(name)) groups.set(name, []);
    if (!turn || turn.name !== name) {
      turn = { name, index, timecode: segment.timecode, chars: 0, snippet: "" };
      groups.get(name).push(turn);
    }
    const text = String(segment.text || "");
    turn.chars += text.replace(/\s+/g, "").length;
    if (turn.snippet.length < 90) turn.snippet = (turn.snippet + " " + text).trim().slice(0,90);
  }
  return groups;
}

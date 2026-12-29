import { LineCounter, isCollection, isNode, isPair, isMap, parseDocument, type Document, type Pair } from 'yaml';

import { pointerSegments } from './navigation.visitor.js';

export type FindConfigPosition = (pointer: string) => { line?: number; column?: number };

/** What to point at for a setting: its name, or its list or object, which the next segment looks into. */
const getPairNode = ({ key, value }: Pair): unknown => (isCollection(value) ? value : key);

/** The node a pointer leads to, or the deepest one on the way when a setting is missing. */
function findNode(document: Document, segments: string[]): unknown {
  let node: unknown = document.contents;
  for (const segment of segments) {
    if (!isCollection(node)) break;
    const next = isMap(node) ? node.items.find((pair) => String(pair.key) === segment) : node.items[Number(segment)];
    if (next === undefined) break;
    node = isPair(next) ? getPairNode(next) : next;
  }
  return node;
}

/** Where each setting of documentation.json is written. JSON is YAML too, and the YAML reader keeps positions. */
export function createConfigPositionFinder(text: string): FindConfigPosition {
  const lineCounter = new LineCounter();
  let document: Document | undefined;
  return (pointer) => {
    document ??= parseDocument(text, { lineCounter });
    const node = findNode(document, pointerSegments(pointer));
    if (!isNode(node) || !node.range) return {};
    const { line, col } = lineCounter.linePos(node.range[0]);
    return { line, column: col };
  };
}

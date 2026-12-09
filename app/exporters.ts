// Exporters: CaboCha format and CoNLL-U format
//
// Real CaboCha can print its analysis in several formats (-f0..-f4).
// The most widely used one is the "chunked" format (-f1):
//
//   * 0 5D 1/2 0.000000
//   太郎 名詞,固有名詞,人名,名,*,*,太郎,タロウ,タロー
//   は 助詞,係助詞,*,*,*,*,は,ハ,ワ
//   * 1 5D 0/1 0.000000
//   ...
//   EOS
//
// Each chunk header is: * <chunk id> <link>D <head>/<func> <score>
// where head/func are morpheme positions *inside* the chunk.
// This module reproduces that format from the analyzer's data so results
// can be piped into tools that consume CaboCha output.
//
// CoNLL-U (https://universaldependencies.org/format.html) is the standard
// format of Universal Dependencies treebanks. Morphemes inside a chunk
// attach to the chunk head; the chunk head attaches to the head of its
// dependency target; the sentence root attaches to 0.

import { MorphemeToken, Chunk, ChunkDependency, SentenceInfo } from './types';

function chunkSurface(morphemes: MorphemeToken[], chunk: Chunk): string {
  return chunk.morphemeIndices.map(i => morphemes[i].surface_form).join('');
}

function featureString(m: MorphemeToken): string {
  const star = (v: string) => (v && v !== '' ? v : '*');
  return [
    m.pos, m.pos_detail_1, m.pos_detail_2, m.pos_detail_3,
    m.conjugated_type, m.conjugated_form,
    m.basic_form, m.reading, m.pronunciation,
  ].map(star).join(',');
}

/**
 * CaboCha -f1 style output, one block per sentence, separated by EOS.
 * Chunk ids and links are sentence-local, exactly as CaboCha prints them.
 */
export function toCaboChaFormat(
  morphemes: MorphemeToken[],
  chunks: Chunk[],
  sentences: SentenceInfo[],
): string {
  const lines: string[] = [];

  for (const sentence of sentences) {
    const localChunks = sentence.chunkIndices;
    const localId = new Map<number, number>();
    localChunks.forEach((ci, local) => localId.set(ci, local));

    for (const ci of localChunks) {
      const chunk = chunks[ci];
      const headLocal = chunk.morphemeIndices.indexOf(chunk.headIndex);
      const funcLocal = chunk.funcIndex >= 0
        ? chunk.morphemeIndices.indexOf(chunk.funcIndex)
        : headLocal;
      const linkLocal = chunk.link >= 0 ? localId.get(chunk.link) ?? -1 : -1;
      lines.push(`* ${localId.get(ci)} ${linkLocal}D ${headLocal}/${funcLocal} 0.000000`);
      for (const mi of chunk.morphemeIndices) {
        const m = morphemes[mi];
        lines.push(`${m.surface_form}\t${featureString(m)}`);
      }
    }
    lines.push('EOS');
  }

  return lines.join('\n') + '\n';
}

// IPAdic POS → Universal POS (rough mapping)
const UPOS_MAP: Record<string, string> = {
  '名詞': 'NOUN',
  '代名詞': 'PRON',
  '動詞': 'VERB',
  '形容詞': 'ADJ',
  '形容動詞': 'ADJ',
  '副詞': 'ADV',
  '連体詞': 'DET',
  '接続詞': 'CCONJ',
  '助詞': 'PART',
  '助動詞': 'AUX',
  '感動詞': 'INTJ',
  '記号': 'PUNCT',
  '接頭詞': 'PART',
  '接頭辞': 'PART',
  'フィラー': 'INTJ',
  'その他': 'X',
};

// Japanese chunk label → Universal Dependencies relation (approximation)
const DEPREL_MAP: Record<string, string> = {
  '主格': 'nsubj',
  '主題': 'nsubj',
  '目的格': 'obj',
  '与格': 'iobj',
  '具格': 'obl',
  '方向格': 'obl',
  '起点格': 'obl',
  '比較格': 'obl',
  '到達格': 'obl',
  '共同格': 'obl',
  '並立格': 'conj',
  '並立': 'conj',
  '連体修飾': 'acl',
  '連用修飾': 'advmod',
  '連用': 'advcl',
  '理由': 'advcl',
  '逆接': 'advcl',
  '条件': 'advcl',
  '譲歩': 'advcl',
  '様態': 'advcl',
  '引用': 'ccomp',
  '接続': 'cc',
  '副助詞': 'advmod',
  '終助詞': 'discourse',
  '係り受け': 'dep',
};

/**
 * CoNLL-U output, one tree per sentence.
 * Token ids are sentence-local and 1-based, as required by the format.
 */
export function toCoNLLU(
  morphemes: MorphemeToken[],
  chunks: Chunk[],
  chunkDependencies: ChunkDependency[],
  sentences: SentenceInfo[],
): string {
  // morpheme index → head morpheme index (global), and its relation label
  const headOf = new Map<number, number>();
  const labelOf = new Map<number, string>();

  for (const chunk of chunks) {
    for (const mi of chunk.morphemeIndices) {
      if (mi !== chunk.headIndex) {
        headOf.set(mi, chunk.headIndex);
        labelOf.set(mi, 'dep');
      }
    }
  }
  for (const dep of chunkDependencies) {
    const fromHead = chunks[dep.fromChunkIndex].headIndex;
    const toHead = chunks[dep.toChunkIndex].headIndex;
    headOf.set(fromHead, toHead);
    labelOf.set(fromHead, dep.label);
  }

  const blocks: string[] = [];

  for (const sentence of sentences) {
    const lines: string[] = [`# text = ${sentence.text}`];
    const localId = new Map<number, number>();
    sentence.morphemeIndices.forEach((mi, k) => localId.set(mi, k + 1));

    for (const mi of sentence.morphemeIndices) {
      const m = morphemes[mi];
      const headGlobal = headOf.get(mi);
      const headLocal = headGlobal === undefined ? 0 : localId.get(headGlobal) ?? 0;
      const isRoot = headGlobal === undefined;
      const jpLabel = labelOf.get(mi) ?? '';
      const deprel = isRoot ? 'root' : (DEPREL_MAP[jpLabel] ?? 'dep');
      const upos = m.pos === '名詞' && m.pos_detail_1 === '代名詞'
        ? 'PRON'
        : (UPOS_MAP[m.pos] ?? 'X');
      const xpos = [m.pos, m.pos_detail_1, m.pos_detail_2, m.pos_detail_3]
        .filter(v => v && v !== '*')
        .join('-') || '_';
      const misc = jpLabel ? `Label=${jpLabel}` : '_';
      lines.push([
        String(localId.get(mi)),
        m.surface_form,
        m.basic_form || m.surface_form,
        upos,
        xpos,
        '_', // FEATS
        String(headLocal),
        deprel,
        '_', // DEPS
        misc,
      ].join('\t'));
    }
    blocks.push(lines.join('\n'));
  }

  return blocks.join('\n\n') + '\n';
}

/** JSON export of the full analysis result */
export function toJSONExport(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export { chunkSurface };

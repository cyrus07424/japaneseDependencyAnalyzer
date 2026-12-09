import { MorphemeToken, DependencyRelation, Chunk, ChunkDependency, SentenceInfo } from './types';

/**
 * CaboCha-inspired Japanese dependency parser
 *
 * CaboCha (工藤拓, https://taku910.github.io/cabocha/) is a Japanese
 * dependency parser that works in stages:
 *   0. Sentence splitting – CaboCha/MeCab process text sentence by sentence;
 *      dependencies never cross a sentence boundary and every sentence has
 *      exactly one root (its final chunk).
 *   1. Bunsetsu (文節) segmentation – group morphemes into chunks consisting
 *      of content words (自立語) followed by functional words (付属語).
 *   2. Dependency parsing – for each chunk choose exactly one head chunk to
 *      its right (Japanese is strictly head-final, so links always point
 *      right and the resulting graph is a projective tree).
 *
 * The original CaboCha learns stages 1–2 with SVMs over morphological
 * features. This implementation encodes the same feature distinctions as
 * explicit rules, following CaboCha / ChaSen / KNP conventions:
 *
 * Chunking rules (when a morpheme does NOT open a new chunk):
 *   - functional words: 助詞, 助動詞, 記号, and non-independent forms
 *     (名詞・動詞・形容詞の非自立/接尾) always attach to the current chunk
 *   - a morpheme right after a prefix (接頭詞 お/ご/…) belongs to the
 *     prefix's chunk ("お金持ち", "ご意見")
 *   - adjacent content nouns form one compound-noun chunk
 *     ("係り受け解析ツール", "日本語")
 *   - a サ変名詞 directly followed by する/できる forms one chunk ("改善する")
 *   - a 連用形 verb directly adjacent to a noun/verb forms compound words
 *     ("係り受け", "読み終わる")
 *   - 連体詞 (この/その/大きな) opens a new chunk (IPAdic tags it 連体詞,
 *     it is a content word, not a functional word)
 *
 * Head / functional word follow CaboCha's chunk format:
 *   - head (主辞) = the main content word: for predicate chunks the first
 *     content verb/adjective, for noun chunks the last content noun
 *     (サ変名詞+する takes the verb as head)
 *   - func (機能語) = the first functional morpheme after the head
 *     (particles, auxiliaries, non-independent verbs such as いる in
 *     "走っている")
 *
 * Dependency rules distinguish particles by their IPAdic sub-category,
 * which is essential because the same surface form is ambiguous:
 *   - が: 格助詞 (subject) vs 接続助詞 (adversative)
 *   - と: 格助詞・引用 (quotation) vs 並立助詞 (parallel) vs 接続助詞 (conditional)
 *   - から: 格助詞 (source) vs 接続助詞 (reason)
 *   - で: 格助詞 (place/means) vs 接続助詞 (continuative)
 * Subjects (が) attach to the *nearest* following predicate, which is what
 * makes relative clauses work ("私が買った本は…" – 私が→買った, not the main
 * predicate), while topics (は) attach to the main (rightmost
 * non-conjunctive) predicate of the sentence ("僕は彼が来ると思う" –
 * 僕は→思う). Subordinate clauses marked by から/ので/けど/のに/と(条件)
 * also attach to the main predicate, whereas て-form chains attach to the
 * nearest following predicate, mirroring CaboCha's learned behaviour.
 */

// ---------------------------------------------------------------------------
// Morpheme feature helpers
// ---------------------------------------------------------------------------

const SENTENCE_END_SURFACES = new Set(['。', '！', '？', '!', '?', '‥', '…']);
const CLOSING_SURFACES = new Set(['」', '』', '）', ')', '】', '〕', '"', '”', '’']);

function isContentNoun(m: MorphemeToken): boolean {
  return (
    m.pos === '名詞' &&
    !['接尾', '非自立'].includes(m.pos_detail_1)
  );
}

/** Noun-like morpheme that can be part of a compound noun sequence */
function isCompoundNounPart(m: MorphemeToken): boolean {
  return (
    m.pos === '名詞' &&
    ['一般', '固有名詞', 'サ変接続', '形容動詞語幹', '副詞可能', '数'].includes(m.pos_detail_1)
  );
}

function isRenyouVerb(m: MorphemeToken): boolean {
  return (
    m.pos === '動詞' &&
    (m.conjugated_form === '連用形' || m.conjugated_form === '連用タ接続')
  );
}

/** Functional morpheme in CaboCha's sense (付属語 + 非自立/接尾 forms) */
function isFunctional(m: MorphemeToken): boolean {
  if (m.pos === '助詞' || m.pos === '助動詞' || m.pos === '記号') return true;
  if ((m.pos === '名詞' || m.pos === '動詞' || m.pos === '形容詞') &&
      (m.pos_detail_1 === '非自立' || m.pos_detail_1 === '接尾')) return true;
  return false;
}

const SPEECH_VERBS = new Set([
  '言う', '思う', '聞く', '考える', '答える', '呼ぶ', '書く', '話す',
  '尋ねる', '頼む', '伝える', '感じる', '信じる', '決める', '知る',
]);

// Distinctive multi-character time expressions (prefix match is safe) and
// single-character ones (exact match only, so 日本語 is not a "time noun").
const TIME_PREFIXES = [
  '今日', '昨日', '明日', '明後日', '一昨日', '今朝', '今晩', '毎朝', '毎晩',
  '毎年', '去年', '今年', '来年', '先週', '今週', '来週', '先月', '今月',
  '来月', '最近', '将来', '午前', '午後', '夕方', '以前', '以後', '現在',
];
const TIME_EXACT = new Set(['朝', '昼', '夜', '晩', '今', '時', '頃', 'ころ', '時間', '過去']);

const PERSON_HINTS = [
  '友達', '友人', '先生', '学生', '生徒', '彼', '彼女', '私', '僕', '君',
  'あなた', '母', '父', '子', '家族', '人', '方', '者', 'さん',
];

function isPersonSurface(surface: string): boolean {
  return PERSON_HINTS.some(w => surface.includes(w));
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

export class DependencyParser {

  // -----------------------------------------------------------------------
  // Sentence splitting
  // -----------------------------------------------------------------------

  /**
   * Split a morpheme stream into sentences. A sentence ends at a
   * sentence-final punctuation morpheme (。！？…); closing brackets/quotes
   * immediately after it belong to the same sentence.
   */
  splitSentences(morphemes: MorphemeToken[]): SentenceInfo[] {
    const sentences: SentenceInfo[] = [];
    let current: number[] = [];

    const flush = () => {
      if (current.length === 0) return;
      sentences.push({
        index: sentences.length,
        text: current.map(i => morphemes[i].surface_form).join(''),
        morphemeIndices: current,
        chunkIndices: [],
      });
      current = [];
    };

    for (let i = 0; i < morphemes.length; i++) {
      current.push(i);
      if (SENTENCE_END_SURFACES.has(morphemes[i].surface_form)) {
        // Closing brackets/quotes right after the punctuation belong to
        // this sentence ("…た。」次は…")
        while (i + 1 < morphemes.length && CLOSING_SURFACES.has(morphemes[i + 1].surface_form)) {
          i++;
          current.push(i);
        }
        flush();
      }
    }
    flush();

    return sentences;
  }

  // -----------------------------------------------------------------------
  // Bunsetsu segmentation
  // -----------------------------------------------------------------------

  segmentIntoChunks(morphemes: MorphemeToken[]): Chunk[] {
    const sentences = this.splitSentences(morphemes);
    const chunks: Chunk[] = [];

    for (const sentence of sentences) {
      const idxs = sentence.morphemeIndices;
      const boundaries: number[] = [0]; // positions within idxs

      for (let k = 1; k < idxs.length; k++) {
        if (this.startsNewChunk(morphemes[idxs[k - 1]], morphemes[idxs[k]])) {
          boundaries.push(k);
        }
      }

      boundaries.forEach((startPos, b) => {
        const endPos = b + 1 < boundaries.length ? boundaries[b + 1] - 1 : idxs.length - 1;
        const chunk = this.buildChunk(
          morphemes,
          idxs[startPos],
          idxs[endPos],
          sentence.index,
        );
        sentence.chunkIndices.push(chunks.length);
        chunks.push(chunk);
      });
    }

    return chunks;
  }

  /**
   * True when `cur` opens a new bunsetsu after `prev`.
   * The exceptions encode CaboCha/KNP compound-word conventions.
   */
  private startsNewChunk(prev: MorphemeToken, cur: MorphemeToken): boolean {
    // Functional words never open a chunk
    if (isFunctional(cur)) return false;

    // A prefix (お/ご/…) glues to the following word
    if (prev.pos === '接頭詞') return false;

    // Compound nouns: adjacent content nouns form one chunk (係り受け解析ツール)
    if (isContentNoun(cur) && isCompoundNounPart(prev)) return false;

    // サ変名詞 + する/できる/なさる …: one verbal chunk (改善する, 勉強できる)
    if (cur.pos === '動詞' && prev.pos === '名詞' && prev.pos_detail_1 === 'サ変接続') {
      return false;
    }

    // 連用形 verb as a compound element: 係り+受け (noun+renyou verb),
    // 受け+解析 (renyou verb+noun), 読み+終わる (renyou verb+verb)
    if (isRenyouVerb(cur) && isContentNoun(prev)) return false;
    if (isContentNoun(cur) && isRenyouVerb(prev)) return false;
    if (cur.pos === '動詞' && isRenyouVerb(prev)) return false;

    // Content words open a new chunk
    return [
      '名詞', '動詞', '形容詞', '形容動詞', '副詞',
      '連体詞', '接続詞', '感動詞', '接頭詞',
    ].includes(cur.pos);
  }

  private buildChunk(
    morphemes: MorphemeToken[],
    start: number,
    end: number,
    sentenceIndex: number,
  ): Chunk {
    const morphemeIndices: number[] = [];
    for (let i = start; i <= end; i++) morphemeIndices.push(i);

    const headIndex = this.findHeadIndex(morphemes, morphemeIndices);

    // CaboCha func = first functional morpheme after the head
    let funcIndex = -1;
    for (let i = headIndex + 1; i <= end; i++) {
      if (isFunctional(morphemes[i])) { funcIndex = i; break; }
    }

    // Last particle in the chunk (determines case/clause relations)
    let particleIndex = -1;
    for (let i = end; i >= start; i--) {
      if (morphemes[i].pos === '助詞') { particleIndex = i; break; }
    }

    return { morphemeIndices, headIndex, funcIndex, particleIndex, sentenceIndex, link: -1 };
  }

  /**
   * CaboCha head (主辞) selection:
   *  - predicate-initial chunk (動詞/形容詞/形容動詞 first): that word
   *  - サ変名詞 + verb: the verb
   *  - noun chunk: the last content noun (compound nouns are head-final)
   *  - otherwise: the first content word
   */
  private findHeadIndex(morphemes: MorphemeToken[], idxs: number[]): number {
    const content = idxs.filter(i => !isFunctional(morphemes[i]) && morphemes[i].pos !== '接頭詞');
    if (content.length === 0) return idxs[0];

    const first = morphemes[content[0]];
    if (first.pos === '動詞' || first.pos === '形容詞' || first.pos === '形容動詞') {
      return content[0];
    }

    // サ変名詞 directly followed by a verb → the verb is the head
    if (first.pos === '名詞' && first.pos_detail_1 === 'サ変接続' && content.length > 1) {
      const second = morphemes[content[1]];
      if (second.pos === '動詞' && content[1] === content[0] + 1) return content[1];
    }

    if (first.pos === '名詞') {
      // Last content noun in the chunk
      for (let k = content.length - 1; k >= 0; k--) {
        if (morphemes[content[k]].pos === '名詞') return content[k];
      }
    }

    return content[0];
  }

  // -----------------------------------------------------------------------
  // Chunk feature accessors (used by the dependency rules and 5W1H)
  // -----------------------------------------------------------------------

  headMorpheme(morphemes: MorphemeToken[], chunk: Chunk): MorphemeToken {
    return morphemes[chunk.headIndex];
  }

  /** Last particle (助詞) of the chunk, e.g. the case marker of a noun chunk */
  trailingParticle(morphemes: MorphemeToken[], chunk: Chunk): MorphemeToken | null {
    return chunk.particleIndex >= 0 ? morphemes[chunk.particleIndex] : null;
  }

  /**
   * Clause-linking particle of a predicate chunk: the first 接続助詞
   * (て/から/が/のに/と/し/ながら…), or a conditional ば/たら/なら form.
   */
  clauseParticle(morphemes: MorphemeToken[], chunk: Chunk): MorphemeToken | null {
    for (const i of chunk.morphemeIndices) {
      const m = morphemes[i];
      if (i <= chunk.headIndex) continue;
      if (m.pos === '助詞' && m.pos_detail_1 === '接続助詞') return m;
      if (['ば', 'たら', 'なら'].includes(m.surface_form) &&
          (m.pos === '助詞' || m.pos === '助動詞')) return m;
    }
    return null;
  }

  /** All particles of the chunk, in order */
  particles(morphemes: MorphemeToken[], chunk: Chunk): MorphemeToken[] {
    return chunk.morphemeIndices
      .map(i => morphemes[i])
      .filter(m => m.pos === '助詞');
  }

  /**
   * Chunk contains a copula auxiliary in a final/attributive form
   * (だ/です) → nominal predicate. The continuative forms (に/で, as in
   * 静かに) are adverbial and do not count.
   */
  hasCopula(morphemes: MorphemeToken[], chunk: Chunk): boolean {
    return chunk.morphemeIndices.some(i => {
      const m = morphemes[i];
      return m.pos === '助動詞' &&
        ['だ', 'です'].includes(m.basic_form) &&
        (m.conjugated_form === '基本形' || m.conjugated_form === '連体形' ||
         m.conjugated_form === '仮定形');
    });
  }

  /**
   * Chunk is a predicate: verb / adjective / 形容動詞 / noun+copula.
   * A bare continuative adjective (美味しく, 連用形 with no auxiliary and
   * no clause particle) is an adverbial modifier, not a clause predicate,
   * so subjects and case chunks skip over it to the main verb.
   */
  isPredicate(morphemes: MorphemeToken[], chunk: Chunk): boolean {
    const head = this.headMorpheme(morphemes, chunk);
    if (head.pos === '動詞') return true;
    if (head.pos === '形容詞' || head.pos === '形容動詞') {
      const isContinuative =
        head.conjugated_form === '連用形' || head.conjugated_form === '連用テ接続';
      if (isContinuative &&
          !chunk.morphemeIndices.some(i => morphemes[i].pos === '助動詞') &&
          !this.clauseParticle(morphemes, chunk)) {
        return false;
      }
      return true;
    }
    if (head.pos === '名詞' && this.hasCopula(morphemes, chunk)) return true;
    return false;
  }

  /**
   * A "main" predicate: a predicate that is not a conjunctive chain element
   * (て-form / bare 連用形 / ながら / たり). Subordinate clauses and topics
   * attach to the rightmost main predicate of the sentence.
   */
  isMainPredicate(morphemes: MorphemeToken[], chunk: Chunk): boolean {
    if (!this.isPredicate(morphemes, chunk)) return false;
    const clause = this.clauseParticle(morphemes, chunk);
    if (clause && ['て', 'で', 'ながら', 'たり', 'つつ'].includes(clause.surface_form)) {
      // Conjunctive — unless the chunk continues after the clause particle
      // into a final predicate with auxiliaries ("持って行かなかった":
      // て + 行く(非自立) + ない + た is the main predicate of its clause).
      const clausePos = chunk.morphemeIndices.indexOf(
        chunk.morphemeIndices.find(i => morphemes[i] === clause)!,
      );
      const after = chunk.morphemeIndices.slice(clausePos + 1);
      const hasFinalAux = after.some(i => morphemes[i].pos === '助動詞');
      if (!hasFinalAux) return false;
    }
    const head = this.headMorpheme(morphemes, chunk);
    // Bare continuative verb/adjective without auxiliaries is a chain element
    if ((head.pos === '動詞' || head.pos === '形容詞') &&
        (head.conjugated_form === '連用形' || head.conjugated_form === '連用テ接続') &&
        !chunk.morphemeIndices.some(i => morphemes[i].pos === '助動詞') &&
        !clause) {
      return false;
    }
    return true;
  }

  // -----------------------------------------------------------------------
  // Dependency parsing (per sentence)
  // -----------------------------------------------------------------------

  parseChunkDependencies(morphemes: MorphemeToken[], chunks: Chunk[]): ChunkDependency[] {
    const deps: ChunkDependency[] = [];
    const sentences = this.splitSentences(morphemes);

    // Map chunks to sentences via chunk.sentenceIndex
    const bySentence = new Map<number, number[]>();
    chunks.forEach((chunk, ci) => {
      const list = bySentence.get(chunk.sentenceIndex) ?? [];
      list.push(ci);
      bySentence.set(chunk.sentenceIndex, list);
    });

    for (const sentence of sentences) {
      const group = bySentence.get(sentence.index) ?? [];
      for (let pos = 0; pos < group.length; pos++) {
        const ci = group[pos];
        if (pos === group.length - 1) {
          chunks[ci].link = -1; // sentence-final chunk is the root
          continue;
        }
        const linkPos = this.resolveLink(morphemes, chunks, group, pos);
        const link = group[linkPos];
        chunks[ci].link = link;
        deps.push({
          fromChunkIndex: ci,
          toChunkIndex: link,
          label: this.resolveLabel(morphemes, chunks, group, pos, linkPos),
        });
      }
    }

    return deps;
  }

  /**
   * Choose the head chunk position (within the sentence group) for the
   * chunk at `pos`. Links always point right, guaranteeing a projective
   * tree whose root is the sentence-final chunk.
   */
  private resolveLink(
    morphemes: MorphemeToken[],
    chunks: Chunk[],
    group: number[],
    pos: number,
  ): number {
    const chunk = chunks[group[pos]];
    const head = this.headMorpheme(morphemes, chunk);
    const clause = this.clauseParticle(morphemes, chunk);
    const trailing = this.trailingParticle(morphemes, chunk);
    const lastPos = group.length - 1;

    const nearest = (pred: (p: number) => boolean): number => {
      for (let p = pos + 1; p <= lastPos; p++) if (pred(p)) return p;
      return -1;
    };
    const isPredAt = (p: number) => this.isPredicate(morphemes, chunks[group[p]]);
    const isMainPredAt = (p: number) => this.isMainPredicate(morphemes, chunks[group[p]]);
    const isNounAt = (p: number) =>
      this.headMorpheme(morphemes, chunks[group[p]]).pos === '名詞';
    const nearestPredicate = () => nearest(isPredAt);
    const nearestMainPredicate = () => nearest(isMainPredAt);
    const nearestNoun = () => nearest(isNounAt);
    const rightmostMainPredicate = (): number => {
      for (let p = lastPos; p > pos; p--) if (isMainPredAt(p)) return p;
      return -1;
    };

    // 0. Attributive (relative-clause) predicate → the noun it modifies
    //    ("買った本", "走っている犬", "美しい花")
    if (this.isAttributivePredicateLocal(morphemes, chunks, group, pos)) {
      return pos + 1;
    }

    // 1. Clause-linking particles (接続助詞) on predicate chunks
    if (clause && this.isPredicate(morphemes, chunk)) {
      const s = clause.surface_form;
      const chunkParticles = this.particles(morphemes, chunk).map(p => p.surface_form);
      if (s === 'て' || s === 'で') {
        // 〜ても/〜でも is concessive → main predicate; plain て-chain → nearest
        if (chunkParticles.includes('も')) { const mp = rightmostMainPredicate(); return mp >= 0 ? mp : fallback(pos, lastPos); }
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if (['から', 'ので', 'けど', 'けれど', 'けれども', 'のに', 'が', 'し'].includes(s)) {
        { const mp = rightmostMainPredicate(); return mp >= 0 ? mp : fallback(pos, lastPos); }
      }
      if (s === 'と' || s === 'ば' || s === 'たら' || s === 'なら') {
        { const mp = rightmostMainPredicate(); return mp >= 0 ? mp : fallback(pos, lastPos); }
      }
      if (['ながら', 'たり', 'つつ'].includes(s)) {
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
    }

    // 2. Case / topic / parallel particles (trailing particle of the chunk)
    if (trailing) {
      const s = trailing.surface_form;
      const detail1 = trailing.pos_detail_1;
      const detail2 = trailing.pos_detail_2;

      if (s === 'の' && detail1 === '連体化') {
        { const nn = nearestNoun(); if (nn >= 0) return nn; const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if (s === 'が' && detail1 === '格助詞') {
        // Subject → nearest predicate (relative-clause subjects included)
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if (s === 'は') {
        // Topic → main predicate of the sentence
        { const mp = rightmostMainPredicate(); if (mp >= 0) return mp; const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if (s === 'も' && detail1 === '係助詞') {
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if (s === 'を') {
        const verbPos = nearest(p =>
          this.headMorpheme(morphemes, chunks[group[p]]).pos === '動詞' && isPredAt(p));
        if (verbPos >= 0) return verbPos;
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if (s === 'と' && detail1 === '格助詞' && detail2 === '引用') {
        const speechPos = nearest(p =>
          isPredAt(p) && SPEECH_VERBS.has(this.headMorpheme(morphemes, chunks[group[p]]).basic_form));
        if (speechPos >= 0) return speechPos;
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if ((s === 'と' || s === 'や' || s === 'か') && detail1 === '並立助詞') {
        // Comitative と: a person noun + と before a non-person object
        // chunk ("友達と映画を…") is "with a friend", not a noun list —
        // it modifies the main predicate instead.
        if (s === 'と') {
          const nounPos = nearestNoun();
          if (nounPos >= 0 && isPersonSurface(head.surface_form)) {
            const targetHead = this.headMorpheme(morphemes, chunks[group[nounPos]]);
            const targetTrailing = this.trailingParticle(morphemes, chunks[group[nounPos]]);
            if (!isPersonSurface(targetHead.surface_form) &&
                targetTrailing?.surface_form === 'を') {
              const mp = nearestMainPredicate();
              if (mp >= 0) return mp;
              const np = nearestPredicate();
              return np >= 0 ? np : fallback(pos, lastPos);
            }
          }
        }
        // Parallel nouns: 犬と → 猫が (the next element of the list)
        { const nn = nearestNoun(); if (nn >= 0) return nn; const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if (['に', 'で', 'へ', 'から', 'より', 'まで', 'と'].includes(s) && detail1 === '格助詞') {
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      if (detail1 === '副助詞' || detail1 === '係助詞' || detail1 === '終助詞') {
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      // Any other particle: fall through to head-based rules
    }

    // 3. Bare chunks (no trailing particle), decided by the head word
    if (head.pos === '連体詞') {
      { const nn = nearestNoun(); return nn >= 0 ? nn : fallback(pos, lastPos); }
    }
    if (head.pos === '副詞') {
      const advPos = nearest(p => {
        const hp = this.headMorpheme(morphemes, chunks[group[p]]).pos;
        return hp === '動詞' || hp === '形容詞' || hp === '形容動詞' || hp === '副詞';
      });
      return advPos >= 0 ? advPos : fallback(pos, lastPos);
    }
    if (head.pos === '形容詞' || head.pos === '形容動詞') {
      const isRenyou =
        head.conjugated_form === '連用形' || head.conjugated_form === '連用テ接続';
      // 形容動詞 + な/の (auxiliary だ in 連体形) modifies a noun
      const hasRentaiCopula = chunk.morphemeIndices.some(i =>
        morphemes[i].pos === '助動詞' &&
        (morphemes[i].conjugated_form === '連体形' || morphemes[i].conjugated_form === '連体形-一般'));
      if (!isRenyou || hasRentaiCopula) {
        const nounPos = nearestNoun();
        if (nounPos >= 0) return nounPos;
      }
      { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
    }
    if (head.pos === '動詞') {
      // Continuative verb without auxiliaries → chain to nearest predicate
      const hasAux = chunk.morphemeIndices.some(i => morphemes[i].pos === '助動詞');
      if ((head.conjugated_form === '連用形' || head.conjugated_form === '連用タ接続') && !hasAux) {
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      // Otherwise the verb is attributive if a noun follows (handled above
      // in most cases); fall back to the nearest predicate.
      const nounPos = nearestNoun();
      if (nounPos >= 0) return nounPos;
      { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
    }
    if (head.pos === '名詞') {
      const endsWithComma = chunk.morphemeIndices.some(
        i => morphemes[i].surface_form === '、',
      );
      // Time nouns modify the main predicate, skipping chain elements
      // such as purpose verb phrases ("昨日、映画を見に行った")
      if (this.isTimeChunk(morphemes, chunk)) {
        const mp = nearestMainPredicate();
        if (mp >= 0) return mp;
        const np = nearestPredicate();
        return np >= 0 ? np : fallback(pos, lastPos);
      }
      if (endsWithComma) {
        const nounPos = nearestNoun();
        if (nounPos >= 0) return nounPos;
        { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
      }
      // Bare noun (apposition, omitted particles) → the following noun
      // chunk in apposition, otherwise the nearest predicate
      if (pos + 1 <= lastPos && isNounAt(pos + 1)) {
        return pos + 1;
      }
      { const np = nearestPredicate(); return np >= 0 ? np : fallback(pos, lastPos); }
    }
    if (head.pos === '接続詞') {
      const mainPos = rightmostMainPredicate();
      return mainPos >= 0 ? mainPos : fallback(pos, lastPos);
    }

    // 4. Default: nearest chunk to the right (CaboCha proximity preference)
    return fallback(pos, lastPos);
  }

  private isAttributivePredicateLocal(
    morphemes: MorphemeToken[],
    chunks: Chunk[],
    group: number[],
    pos: number,
  ): boolean {
    const chunk = chunks[group[pos]];
    if (!this.isPredicate(morphemes, chunk)) return false;
    if (pos + 1 >= group.length) return false;
    const next = chunks[group[pos + 1]];
    if (this.headMorpheme(morphemes, next).pos !== '名詞') return false;
    const clause = this.clauseParticle(morphemes, chunk);
    if (clause) {
      // A predicate carrying a clause particle (から/と/けど/のに…) heads a
      // subordinate clause, not a relative clause — except 〜ている/〜てくる
      // forms, where て is followed by a non-independent verb inside the
      // same chunk ("走っている犬").
      if (clause.surface_form !== 'て') return false;
      const hasNonIndependentVerb = chunk.morphemeIndices.some(
        i => morphemes[i].pos === '動詞' && morphemes[i].pos_detail_1 === '非自立',
      );
      if (!hasNonIndependentVerb) return false;
    }
    const head = this.headMorpheme(morphemes, chunk);
    if (head.pos === '動詞' &&
        (head.conjugated_form === '連用形' || head.conjugated_form === '連用テ接続') &&
        !chunk.morphemeIndices.some(i => morphemes[i].pos === '助動詞') &&
        !chunk.morphemeIndices.some(i => morphemes[i].pos === '動詞' && morphemes[i].pos_detail_1 === '非自立')) {
      return false;
    }
    // Adjectives in continuative form modify predicates, not nouns
    if (head.pos === '形容詞' &&
        (head.conjugated_form === '連用形' || head.conjugated_form === '連用テ接続')) {
      return false;
    }
    return true;
  }

  private isTimeChunk(morphemes: MorphemeToken[], chunk: Chunk): boolean {
    const head = this.headMorpheme(morphemes, chunk);
    if (head.pos !== '名詞') return false;
    if (head.pos_detail_1 === '副詞可能') return true;
    const s = head.surface_form;
    return TIME_EXACT.has(s) || TIME_PREFIXES.some(w => s.startsWith(w));
  }

  private resolveLabel(
    morphemes: MorphemeToken[],
    chunks: Chunk[],
    group: number[],
    pos: number,
    _linkPos: number,
  ): string {
    const chunk = chunks[group[pos]];
    const head = this.headMorpheme(morphemes, chunk);
    const clause = this.clauseParticle(morphemes, chunk);
    const trailing = this.trailingParticle(morphemes, chunk);

    if (clause && this.isPredicate(morphemes, chunk)) {
      const s = clause.surface_form;
      const parts = this.particles(morphemes, chunk).map(p => p.surface_form);
      if ((s === 'て' || s === 'で') && parts.includes('も')) return '譲歩';
      switch (s) {
        case 'から': case 'ので': return '理由';
        case 'けど': case 'けれど': case 'けれども': case 'のに': return '逆接';
        case 'が': return '逆接';
        case 'と': case 'ば': case 'たら': case 'なら': return '条件';
        case 'し': return '並立';
        case 'ながら': return '様態';
        case 'たり': return '並立';
        case 'て': case 'で': return '連用';
        default: return '連用';
      }
    }

    if (trailing) {
      const s = trailing.surface_form;
      const d1 = trailing.pos_detail_1;
      const d2 = trailing.pos_detail_2;
      if (s === 'の' && d1 === '連体化') return '連体修飾';
      if (s === 'が' && d1 === '格助詞') return '主格';
      if (s === 'は') return '主題';
      if (s === 'も') return '主題';
      if (s === 'を') return '目的格';
      if (s === 'に') return '与格';
      if (s === 'で' && d1 === '格助詞') return '具格';
      if (s === 'へ') return '方向格';
      if (s === 'から' && d1 === '格助詞') return '起点格';
      if (s === 'より') return '比較格';
      if (s === 'まで') return '到達格';
      if (s === 'と' && d1 === '格助詞' && d2 === '引用') return '引用';
      if (s === 'と' && _linkPos >= 0 && this.isPredicate(morphemes, chunks[group[_linkPos]])) {
        return '共同格'; // comitative と resolved to a predicate
      }
      if (s === 'と' && d1 === '並立助詞') return '並立格';
      if (s === 'と' && d1 === '格助詞') return '共同格';
      if (s === 'や' || s === 'か') return '並立格';
      if (d1 === '副助詞') return '副助詞';
      if (d1 === '終助詞') return '終助詞';
    }

    if (head.pos === '連体詞') return '連体修飾';
    if (head.pos === '副詞') return '連用修飾';
    if (head.pos === '形容詞' || head.pos === '形容動詞') {
      return this.isAttributivePredicateLocal(morphemes, chunks, group, pos)
        ? '連体修飾' : '連用修飾';
    }
    if (head.pos === '動詞') {
      return this.isAttributivePredicateLocal(morphemes, chunks, group, pos)
        ? '連体修飾' : '連用';
    }
    if (head.pos === '接続詞') return '接続';
    if (head.pos === '名詞' && this.isTimeChunk(morphemes, chunk)) return '連用修飾';
    if (head.pos === '名詞') return '並立';
    return '係り受け';
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /**
   * Full CaboCha-style parse: sentences, chunks, chunk-level deps, and
   * morpheme-level deps (head morpheme of each chunk as node).
   */
  parseWithChunks(morphemes: MorphemeToken[]): {
    sentences: SentenceInfo[];
    chunks: Chunk[];
    chunkDependencies: ChunkDependency[];
    dependencies: DependencyRelation[];
  } {
    const sentences = this.splitSentences(morphemes);
    const chunks = this.segmentIntoChunks(morphemes);
    // segmentIntoChunks recomputes sentences internally; re-derive the
    // sentence→chunk mapping from chunk.sentenceIndex for the result.
    for (const s of sentences) s.chunkIndices = [];
    chunks.forEach((chunk, ci) => {
      const s = sentences[chunk.sentenceIndex];
      if (s) s.chunkIndices.push(ci);
    });
    const chunkDependencies = this.parseChunkDependencies(morphemes, chunks);
    const dependencies: DependencyRelation[] = chunkDependencies.map(dep => ({
      fromIndex: chunks[dep.fromChunkIndex].headIndex,
      toIndex: chunks[dep.toChunkIndex].headIndex,
      label: dep.label,
    }));
    return { sentences, chunks, chunkDependencies, dependencies };
  }

  /**
   * Convenience wrapper kept for backward compatibility.
   */
  parseDependencies(morphemes: MorphemeToken[]): DependencyRelation[] {
    return this.parseWithChunks(morphemes).dependencies;
  }
}

function fallback(pos: number, lastPos: number): number {
  return Math.min(pos + 1, lastPos);
}

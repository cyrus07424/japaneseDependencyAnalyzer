// 5W1H Analysis for Japanese text
// Extracts Who, What, When, Where, Why, How elements from morphological analysis results

import { MorphemeToken, DependencyRelation, Chunk, ChunkDependency, FiveW1HElement, FiveW1HResult } from './types';
import { DependencyParser } from './dependency-parser';

const PLACE_HINTS = [
  '教室', '学校', '駅', '公園', '店', '家', '会社', '病院', '図書館', '海',
  '山', '川', '空', '国', '市', '町', '村', '県', '都', '府', '区', '部屋',
  '台所', 'キッチン', '庭', '道', '橋', '港', '空港', '大学', '高校', '中学',
  '小学', '食堂', 'レストラン', 'カフェ', 'ホテル', '旅館', '温泉', '寺',
  '神社', '城', '島', '湖', '森', '林', '畑', '田んぼ', '工場', '事務所',
];

const TIME_ADVERBS = new Set([
  'いつも', 'たまに', 'よく', 'すぐ', 'もう', 'まだ', 'さっき', 'これから',
  'やっと', 'ようやく', 'そろそろ', 'まもなく', 'いつ', 'ときどき', '時々',
  '毎日', '毎朝', '毎晩', '毎年',
]);

const FREQUENCY_ADVERBS = new Set(['いつも', 'よく', 'たまに', '時々', 'ときどき', '毎日', '毎朝', '毎晩']);

export class FiveW1HAnalyzer {
  private parser = new DependencyParser();

  /**
   * Analyze 5W1H elements using chunk-level dependency information.
   * When chunks/chunkDependencies are provided the analysis operates on
   * bunsetsu (文節) units and uses the dependency tree to expand noun
   * phrases (連体修飾) and subordinate clauses (理由節), as CaboCha output
   * allows.
   */
  analyze(
    morphemes: MorphemeToken[],
    dependencies: DependencyRelation[],
    chunks?: Chunk[],
    chunkDependencies?: ChunkDependency[],
  ): FiveW1HResult {
    const result: FiveW1HResult = {
      who: [],
      what: [],
      when: [],
      where: [],
      why: [],
      how: []
    };

    if (chunks && chunks.length > 0) {
      const deps = chunkDependencies ?? [];
      result.who   = this.dedupe(this.extractWhoFromChunks(morphemes, chunks, deps));
      result.what  = this.dedupe(this.extractWhatFromChunks(morphemes, chunks, deps));
      result.when  = this.dedupe(this.extractWhenFromChunks(morphemes, chunks));
      result.where = this.dedupe(this.extractWhereFromChunks(morphemes, chunks));
      result.why   = this.dedupe(this.extractWhyFromChunks(morphemes, chunks, deps));
      result.how   = this.dedupe(this.extractHowFromChunks(morphemes, chunks, deps));
    } else {
      // Fallback: morpheme-level analysis
      result.who   = this.extractWho(morphemes, dependencies);
      result.what  = this.extractWhat(morphemes, dependencies);
      result.when  = this.extractWhen(morphemes, dependencies);
      result.where = this.extractWhere(morphemes, dependencies);
      result.why   = this.extractWhy(morphemes, dependencies);
      result.how   = this.extractHow(morphemes, dependencies);
    }

    return result;
  }

  // -----------------------------------------------------------------------
  // Shared chunk helpers
  // -----------------------------------------------------------------------

  private chunkSurface(morphemes: MorphemeToken[], chunk: Chunk): string {
    return chunk.morphemeIndices.map(i => morphemes[i].surface_form).join('');
  }

  /** chunkIndex → indices of chunks that directly depend on it */
  private dependentsMap(deps: ChunkDependency[]): Map<number, number[]> {
    const map = new Map<number, number[]>();
    for (const d of deps) {
      const list = map.get(d.toChunkIndex) ?? [];
      list.push(d.fromChunkIndex);
      map.set(d.toChunkIndex, list);
    }
    return map;
  }

  private labelMap(deps: ChunkDependency[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const d of deps) map.set(`${d.fromChunkIndex}->${d.toChunkIndex}`, d.label);
    return map;
  }

  /**
   * Expand a noun chunk into its full noun phrase by prepending chunks
   * that modify it with 連体修飾 (の-phrases, 連体詞, relative clauses,
   * adjectives), transitively. E.g. 私の + 友達が → "私の友達が",
   * 山田さんが作った + ケーキを → "山田さんが作ったケーキを".
   */
  private expandNounPhrase(
    morphemes: MorphemeToken[],
    chunks: Chunk[],
    deps: ChunkDependency[],
    chunkIndex: number,
  ): { text: string; morphemeIndices: number[] } {
    const dependents = this.dependentsMap(deps);
    const labels = this.labelMap(deps);
    const included = new Set<number>([chunkIndex]);
    const queue = [chunkIndex];
    while (queue.length > 0) {
      const target = queue.shift()!;
      for (const dep of dependents.get(target) ?? []) {
        if (included.has(dep)) continue;
        if (labels.get(`${dep}->${target}`) === '連体修飾') {
          included.add(dep);
          queue.push(dep);
        }
      }
    }
    const ordered = [...included].sort((a, b) => a - b);
    const morphemeIndices = ordered.flatMap(ci => chunks[ci].morphemeIndices);
    return {
      text: ordered.map(ci => this.chunkSurface(morphemes, chunks[ci])).join(''),
      morphemeIndices,
    };
  }

  /**
   * Text of a subordinate clause: the clause chunk plus every chunk that
   * (transitively) depends on it, in original order.
   * E.g. for 降ったから in "雨が強く降ったから" → "雨が強く降ったから".
   */
  private clauseText(
    morphemes: MorphemeToken[],
    chunks: Chunk[],
    deps: ChunkDependency[],
    chunkIndex: number,
  ): { text: string; morphemeIndices: number[] } {
    const dependents = this.dependentsMap(deps);
    const included = new Set<number>([chunkIndex]);
    const queue = [chunkIndex];
    while (queue.length > 0) {
      const target = queue.shift()!;
      for (const dep of dependents.get(target) ?? []) {
        if (!included.has(dep) && chunks[dep].sentenceIndex === chunks[chunkIndex].sentenceIndex) {
          included.add(dep);
          queue.push(dep);
        }
      }
    }
    const ordered = [...included].sort((a, b) => a - b);
    return {
      text: ordered.map(ci => this.chunkSurface(morphemes, chunks[ci])).join(''),
      morphemeIndices: ordered.flatMap(ci => chunks[ci].morphemeIndices),
    };
  }

  private dedupe(elements: FiveW1HElement[]): FiveW1HElement[] {
    const seen = new Set<string>();
    return elements.filter(e => {
      const key = `${e.category}:${e.text}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // -----------------------------------------------------------------------
  // Chunk-based extraction (primary path, uses CaboCha bunsetsu output)
  // -----------------------------------------------------------------------

  /** 誰が: chunks marked with が/は/も (subject/topic particles) */
  private extractWhoFromChunks(
    morphemes: MorphemeToken[], chunks: Chunk[], deps: ChunkDependency[],
  ): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    chunks.forEach((chunk, ci) => {
      const trailing = this.parser.trailingParticle(morphemes, chunk);
      const head = morphemes[chunk.headIndex];
      const s = trailing?.surface_form ?? '';

      if ((s === 'が' || s === 'は' || s === 'も') &&
          trailing?.pos_detail_1 !== '接続助詞' &&
          (head.pos === '名詞' || head.pos === '代名詞')) {
        const confidence = s === 'が' ? 0.9 : s === 'は' ? 0.8 : 0.75;
        const expanded = this.expandNounPhrase(morphemes, chunks, deps, ci);
        elements.push({
          category: 'who',
          text: expanded.text,
          morphemeIndices: expanded.morphemeIndices,
          confidence,
        });
      }
    });
    return elements;
  }

  /** 何を: を-marked chunks (expanded to full noun phrases) + root verbs */
  private extractWhatFromChunks(
    morphemes: MorphemeToken[], chunks: Chunk[], deps: ChunkDependency[],
  ): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    chunks.forEach((chunk, ci) => {
      const trailing = this.parser.trailingParticle(morphemes, chunk);
      const head = morphemes[chunk.headIndex];

      if (trailing?.surface_form === 'を') {
        const expanded = this.expandNounPhrase(morphemes, chunks, deps, ci);
        elements.push({
          category: 'what',
          text: expanded.text,
          morphemeIndices: expanded.morphemeIndices,
          confidence: 0.85,
        });
      } else if ((head.pos === '動詞' || head.pos === '形容詞' || head.pos === '形容動詞') &&
                 chunk.link === -1) {
        // The main predicate of the sentence (root chunk) expresses
        // the action or state
        elements.push({
          category: 'what',
          text: head.basic_form,
          morphemeIndices: [chunk.headIndex],
          confidence: 0.7,
        });
      }
    });
    return elements;
  }

  /** いつ: chunks containing time-related expressions */
  private extractWhenFromChunks(morphemes: MorphemeToken[], chunks: Chunk[]): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    for (const chunk of chunks) {
      const head = morphemes[chunk.headIndex];

      if (head.pos === '副詞' && TIME_ADVERBS.has(head.surface_form)) {
        elements.push({
          category: 'when',
          text: head.surface_form,
          morphemeIndices: [chunk.headIndex],
          confidence: 0.8,
        });
        continue;
      }

      // Numeric date/time: 数 + 年/月/日/時/分/秒 suffix inside the chunk
      const hasDateSuffix = chunk.morphemeIndices.some((mi, k) => {
        const m = morphemes[mi];
        return m.pos === '名詞' && m.pos_detail_1 === '接尾' &&
          ['年', '月', '日', '時', '分', '秒', '週間', '時間'].includes(m.surface_form) &&
          k > 0;
      });
      if (hasDateSuffix) {
        elements.push({
          category: 'when',
          text: this.chunkSurface(morphemes, chunk),
          morphemeIndices: chunk.morphemeIndices,
          confidence: 0.9,
        });
        continue;
      }

      if (head.pos === '名詞' &&
          (head.pos_detail_1 === '副詞可能' || this.isTimeExpression(head.surface_form))) {
        // A time noun marked with subject が is an argument, not a time
        // adverbial ("勉強する時間がない" – 時間 is the subject)
        const trailing = this.parser.trailingParticle(morphemes, chunk);
        if (trailing?.surface_form === 'が') continue;
        elements.push({
          category: 'when',
          text: this.chunkSurface(morphemes, chunk),
          morphemeIndices: chunk.morphemeIndices,
          confidence: 0.9,
        });
      }
    }
    return elements;
  }

  /** どこで: chunks marked with location particles / proper-noun locations */
  private extractWhereFromChunks(morphemes: MorphemeToken[], chunks: Chunk[]): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    for (const chunk of chunks) {
      const trailing = this.parser.trailingParticle(morphemes, chunk);
      const head = morphemes[chunk.headIndex];
      const s = trailing?.surface_form ?? '';

      if (head.pos === '名詞' && head.pos_detail_1 === '固有名詞' && head.pos_detail_2 === '地域') {
        elements.push({
          category: 'where',
          text: this.chunkSurface(morphemes, chunk),
          morphemeIndices: chunk.morphemeIndices,
          confidence: 0.9,
        });
        continue;
      }

      if (head.pos !== '名詞') continue;
      if (s === 'で' && trailing?.pos_detail_1 === '格助詞' && this.isPlaceNoun(head.surface_form)) {
        elements.push({
          category: 'where',
          text: this.chunkSurface(morphemes, chunk),
          morphemeIndices: chunk.morphemeIndices,
          confidence: 0.85,
        });
      } else if ((s === 'に' || s === 'へ') &&
                 head.pos_detail_1 !== '代名詞' &&
                 (this.isPlaceNoun(head.surface_form) ||
                  head.pos_detail_1 === '固有名詞' ||
                  /(学校|会社|病院|駅|店|家|公園|図書館|食堂|空港|部屋|教室)/.test(head.surface_form))) {
        // Destination/existence location. A plain person noun + に is a
        // recipient (与格), not a place, and is excluded above.
        elements.push({
          category: 'where',
          text: this.chunkSurface(morphemes, chunk),
          morphemeIndices: chunk.morphemeIndices,
          confidence: s === 'へ' ? 0.8 : 0.7,
        });
      } else if (s === 'で' && trailing?.pos_detail_1 === '格助詞') {
        // Non-place noun + で is more likely a means/method (see How);
        // still record it as a weak location candidate when it is a
        // facility-like noun.
        if (/(学校|会社|病院|駅|店|家|公園|図書館|食堂|空港)/.test(head.surface_form)) {
          elements.push({
            category: 'where',
            text: this.chunkSurface(morphemes, chunk),
            morphemeIndices: chunk.morphemeIndices,
            confidence: 0.6,
          });
        }
      }
    }
    return elements;
  }

  /** なぜ: subordinate clauses closed by reason/purpose markers */
  private extractWhyFromChunks(
    morphemes: MorphemeToken[], chunks: Chunk[], deps: ChunkDependency[],
  ): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    chunks.forEach((chunk, ci) => {
      const clause = this.parser.clauseParticle(morphemes, chunk);
      const hasPurpose = chunk.morphemeIndices.some(
        i => morphemes[i].surface_form === 'ため' || morphemes[i].surface_form === 'ために',
      );
      if ((clause && (clause.surface_form === 'から' || clause.surface_form === 'ので')) || hasPurpose) {
        const expanded = this.clauseText(morphemes, chunks, deps, ci);
        elements.push({
          category: 'why',
          text: expanded.text,
          morphemeIndices: expanded.morphemeIndices,
          confidence: 0.8,
        });
      }
    });
    return elements;
  }

  /** どのように: manner adverbs, continuative adjectives, instrumental で, によって, ながら */
  private extractHowFromChunks(
    morphemes: MorphemeToken[], chunks: Chunk[], deps: ChunkDependency[],
  ): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    chunks.forEach((chunk, ci) => {
      const trailing = this.parser.trailingParticle(morphemes, chunk);
      const clause = this.parser.clauseParticle(morphemes, chunk);
      const head = morphemes[chunk.headIndex];
      const s = trailing?.surface_form ?? '';

      if (chunk.morphemeIndices.some(i => ['によって', 'により', 'による'].includes(morphemes[i].surface_form))) {
        elements.push({
          category: 'how',
          text: this.chunkSurface(morphemes, chunk),
          morphemeIndices: chunk.morphemeIndices,
          confidence: 0.75,
        });
        return;
      }

      if (clause && clause.surface_form === 'ながら') {
        const expanded = this.clauseText(morphemes, chunks, deps, ci);
        elements.push({
          category: 'how',
          text: expanded.text,
          morphemeIndices: expanded.morphemeIndices,
          confidence: 0.65,
        });
        return;
      }

      if (head.pos === '副詞' &&
          !TIME_ADVERBS.has(head.surface_form) && !FREQUENCY_ADVERBS.has(head.surface_form)) {
        elements.push({
          category: 'how',
          text: head.surface_form,
          morphemeIndices: [chunk.headIndex],
          confidence: 0.7,
        });
      } else if ((head.pos === '形容詞' || head.pos === '形容動詞') && !clause &&
                 (head.conjugated_form === '連用形' || head.conjugated_form === '連用テ接続' ||
                  chunk.morphemeIndices.some(i => morphemes[i].pos === '助動詞' && morphemes[i].conjugated_form === '連用形'))) {
        // Continuative adjective/adverbial form: 美味しく, 静かに
        // (chunks carrying a clause particle — 高くても — are subordinate
        // clauses, not manner expressions, and are skipped)
        elements.push({
          category: 'how',
          text: this.chunkSurface(morphemes, chunk),
          morphemeIndices: chunk.morphemeIndices,
          confidence: 0.7,
        });
      } else if (s === 'で' && trailing?.pos_detail_1 === '格助詞' && head.pos === '名詞' &&
                 !this.isPlaceNoun(head.surface_form)) {
        elements.push({
          category: 'how',
          text: this.chunkSurface(morphemes, chunk),
          morphemeIndices: chunk.morphemeIndices,
          confidence: 0.65,
        });
      }
    });
    return elements;
  }

  private isPlaceNoun(surface: string): boolean {
    return PLACE_HINTS.some(w => surface.includes(w));
  }

  // -----------------------------------------------------------------------
  // Morpheme-level fallback methods (legacy path)
  // -----------------------------------------------------------------------

  private extractWho(morphemes: MorphemeToken[], dependencies: DependencyRelation[]): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    for (let i = 0; i < morphemes.length; i++) {
      const morpheme = morphemes[i];
      if ((morpheme.pos === '名詞' &&
           (morpheme.pos_detail_1 === '固有名詞' ||
            morpheme.pos_detail_1 === '代名詞' ||
            this.isPersonNoun(morpheme.surface_form))) ||
          (morpheme.pos === '代名詞')) {
        const isSubject = this.hasSubjectMarker(morphemes, i);
        const confidence = isSubject ? 0.8 : 0.4;
        if (confidence > 0.3) {
          elements.push({ category: 'who', text: morpheme.surface_form, morphemeIndices: [i], confidence });
        }
      }
    }
    return elements;
  }

  private extractWhat(morphemes: MorphemeToken[], dependencies: DependencyRelation[]): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    for (let i = 0; i < morphemes.length; i++) {
      const morpheme = morphemes[i];
      if (morpheme.pos === '動詞') {
        elements.push({ category: 'what', text: morpheme.basic_form, morphemeIndices: [i], confidence: 0.7 });
      }
      if (morpheme.pos === '名詞' && this.hasObjectMarker(morphemes, i)) {
        elements.push({ category: 'what', text: morpheme.surface_form, morphemeIndices: [i], confidence: 0.8 });
      }
    }
    return elements;
  }

  private extractWhen(morphemes: MorphemeToken[], dependencies: DependencyRelation[]): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    for (let i = 0; i < morphemes.length; i++) {
      const morpheme = morphemes[i];
      if (morpheme.pos === '名詞' && this.isTimeExpression(morpheme.surface_form)) {
        elements.push({ category: 'when', text: morpheme.surface_form, morphemeIndices: [i], confidence: 0.9 });
      }
      if (morpheme.pos === '副詞' && this.isTimeAdverb(morpheme.surface_form)) {
        elements.push({ category: 'when', text: morpheme.surface_form, morphemeIndices: [i], confidence: 0.8 });
      }
    }
    return elements;
  }

  private extractWhere(morphemes: MorphemeToken[], dependencies: DependencyRelation[]): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    for (let i = 0; i < morphemes.length; i++) {
      const morpheme = morphemes[i];
      if (morpheme.pos === '名詞' && this.hasLocationMarker(morphemes, i)) {
        elements.push({ category: 'where', text: morpheme.surface_form, morphemeIndices: [i], confidence: 0.8 });
      }
      if (morpheme.pos === '名詞' &&
          morpheme.pos_detail_1 === '固有名詞' &&
          morpheme.pos_detail_2 === '地域') {
        elements.push({ category: 'where', text: morpheme.surface_form, morphemeIndices: [i], confidence: 0.9 });
      }
    }
    return elements;
  }

  private extractWhy(morphemes: MorphemeToken[], dependencies: DependencyRelation[]): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    for (let i = 0; i < morphemes.length; i++) {
      const morpheme = morphemes[i];
      if (morpheme.pos === '助詞' && this.isReasonMarker(morpheme.surface_form)) {
        const reasonText = this.extractReasonPhrase(morphemes, i);
        if (reasonText) {
          elements.push({
            category: 'why',
            text: reasonText,
            morphemeIndices: this.getReasonIndices(morphemes, i),
            confidence: 0.7
          });
        }
      }
    }
    return elements;
  }

  private extractHow(morphemes: MorphemeToken[], dependencies: DependencyRelation[]): FiveW1HElement[] {
    const elements: FiveW1HElement[] = [];
    for (let i = 0; i < morphemes.length; i++) {
      const morpheme = morphemes[i];
      if (morpheme.pos === '副詞' && this.isMannerAdverb(morpheme.surface_form)) {
        elements.push({ category: 'how', text: morpheme.surface_form, morphemeIndices: [i], confidence: 0.7 });
      }
      if (morpheme.pos === '名詞' && this.hasMethodMarker(morphemes, i)) {
        elements.push({ category: 'how', text: morpheme.surface_form, morphemeIndices: [i], confidence: 0.6 });
      }
    }
    return elements;
  }

  // Helper methods for pattern matching

  private hasSubjectMarker(morphemes: MorphemeToken[], index: number): boolean {
    if (index + 1 < morphemes.length) {
      const nextMorpheme = morphemes[index + 1];
      return nextMorpheme.surface_form === 'は' || nextMorpheme.surface_form === 'が';
    }
    return false;
  }

  private hasObjectMarker(morphemes: MorphemeToken[], index: number): boolean {
    if (index + 1 < morphemes.length) {
      const nextMorpheme = morphemes[index + 1];
      return nextMorpheme.surface_form === 'を';
    }
    return false;
  }

  private hasLocationMarker(morphemes: MorphemeToken[], index: number): boolean {
    if (index + 1 < morphemes.length) {
      const nextMorpheme = morphemes[index + 1];
      return ['で', 'に', 'から', 'へ'].includes(nextMorpheme.surface_form);
    }
    return false;
  }

  private hasMethodMarker(morphemes: MorphemeToken[], index: number): boolean {
    if (index + 1 < morphemes.length) {
      const nextMorpheme = morphemes[index + 1];
      return nextMorpheme.surface_form === 'で' || nextMorpheme.surface_form === 'により';
    }
    return false;
  }

  private isPersonNoun(surface: string): boolean {
    const personWords = ['人', '方', '者', '学生', '先生', '友達', '家族', '母', '父', '子', '私', '僕', '君', 'あなた'];
    return personWords.some(word => surface.includes(word));
  }

  private isTimeExpression(surface: string): boolean {
    // Prefix match only for distinctive multi-character expressions and
    // exact match for single characters, so 日本語/朝日 are not "time".
    const prefixes = ['今日', '昨日', '明日', '明後日', '一昨日', '今朝', '今晩',
      '毎朝', '毎晩', '毎年', '去年', '今年', '来年', '先週', '今週', '来週',
      '先月', '今月', '来月', '午前', '午後', '夕方'];
    const exact = new Set(['朝', '昼', '夜', '晩', '今', 'いま', '時間', '曜日']);
    return exact.has(surface) || prefixes.some(w => surface.startsWith(w));
  }

  private isTimeAdverb(surface: string): boolean {
    return TIME_ADVERBS.has(surface);
  }

  private isReasonMarker(surface: string): boolean {
    return ['ので', 'から', 'ため', 'ために'].includes(surface);
  }

  private isMannerAdverb(surface: string): boolean {
    const mannerAdverbs = ['ゆっくり', '急いで', '丁寧に', '静かに', '大きく', '小さく', 'しっかり', 'きちんと'];
    return mannerAdverbs.includes(surface);
  }

  private extractReasonPhrase(morphemes: MorphemeToken[], reasonMarkerIndex: number): string | null {
    if (reasonMarkerIndex > 0) {
      return morphemes[reasonMarkerIndex - 1].surface_form;
    }
    return null;
  }

  private getReasonIndices(morphemes: MorphemeToken[], reasonMarkerIndex: number): number[] {
    if (reasonMarkerIndex > 0) {
      return [reasonMarkerIndex - 1, reasonMarkerIndex];
    }
    return [reasonMarkerIndex];
  }
}

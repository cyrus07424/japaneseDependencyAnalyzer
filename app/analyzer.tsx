'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import * as d3 from 'd3';
import { AnalysisResult, SentenceInfo } from './types';
import { DependencyParser } from './dependency-parser';
import { KuromojiAnalyzer } from './kuromoji-analyzer';
import { FiveW1HAnalyzer } from './five-w1h-analyzer';
import { toCaboChaFormat, toCoNLLU } from './exporters';

const EXAMPLES: { label: string; text: string }[] = [
  { label: '基本（格関係）', text: '先生が教室で学生にゆっくり英語を教えました。' },
  { label: '連体修飾（関係節）', text: '私が買った本はとても重い。' },
  { label: '引用・複文', text: '僕は彼が来ると思う。' },
  { label: '理由・逆接', text: '雨が降ったから、傘を持って行かなかった。' },
  { label: '並立・複合名詞', text: 'この大きな犬と猫が庭で走っている。日本語の係り受け解析ツールを改善したい。' },
  { label: '条件・譲歩', text: '春になると花が咲く。高くても買いたい。' },
];

export default function JapaneseAnalyzer() {
  const [inputText, setInputText] = useState('');
  const [analysisResult, setAnalysisResult] = useState<AnalysisResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [copied, setCopied] = useState('');
  const svgRefs = useRef(new Map<number, SVGSVGElement>());
  const dependencyParser = new DependencyParser();
  const fiveW1HAnalyzer = new FiveW1HAnalyzer();
  const [kuromojiAnalyzer] = useState(() => new KuromojiAnalyzer());

  // Initialize analyzer with kuromoji
  useEffect(() => {
    const initAnalyzer = async () => {
      try {
        await kuromojiAnalyzer.initialize();
        setIsReady(true);
      } catch (error) {
        console.error('Failed to initialize kuromoji analyzer:', error);
      }
    };

    initAnalyzer();
  }, [kuromojiAnalyzer]);

  const analyzeText = async () => {
    if (!inputText.trim() || !kuromojiAnalyzer.isReady()) return;

    setIsLoading(true);
    setCopied('');

    try {
      // Perform morphological analysis using kuromoji
      const morphemes = kuromojiAnalyzer.tokenize(inputText);

      // CaboCha-style dependency analysis: sentence splitting,
      // bunsetsu segmentation + dependency parsing per sentence
      const { sentences, chunks, chunkDependencies, dependencies } =
        dependencyParser.parseWithChunks(morphemes);

      // Perform 5W1H analysis using chunk information
      const fiveW1H = fiveW1HAnalyzer.analyze(morphemes, dependencies, chunks, chunkDependencies);

      setAnalysisResult({
        morphemes,
        chunks,
        dependencies,
        chunkDependencies,
        sentences,
        fiveW1H
      });

    } catch (error) {
      console.error('Analysis failed:', error);
    } finally {
      setIsLoading(false);
    }
  };

  // Render dependency graphs (one per sentence)
  useEffect(() => {
    if (analysisResult) {
      for (const sentence of analysisResult.sentences) {
        const svgEl = svgRefs.current.get(sentence.index);
        if (svgEl) renderSentenceGraph(sentence, svgEl);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysisResult]);

  /**
   * Render a CaboCha-style bunsetsu dependency graph for one sentence.
   * Each node represents a bunsetsu (文節); arrows show chunk-level dependencies.
   */
  const renderSentenceGraph = (sentence: SentenceInfo, svgEl: SVGSVGElement) => {
    if (!analysisResult) return;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const { morphemes, chunks, chunkDependencies } = analysisResult;
    const localChunks = sentence.chunkIndices;
    if (localChunks.length === 0) return;

    const NODE_W = 110;
    const NODE_H = 36;
    const H_GAP = 20;
    const nodeY = 260;
    const totalWidth = localChunks.length * (NODE_W + H_GAP) + H_GAP;
    const height = 340;

    svg.attr('width', Math.max(totalWidth, 600)).attr('height', height);

    const markerId = `arrow-${sentence.index}`;
    svg.append('defs')
      .append('marker')
      .attr('id', markerId)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 8).attr('refY', 0)
      .attr('markerWidth', 6).attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M 0,-5 L 10,0 L 0,5')
      .style('fill', '#3b82f6');

    const localPos = new Map<number, number>();
    localChunks.forEach((ci, local) => localPos.set(ci, local));
    const cx = (ci: number) => H_GAP + (localPos.get(ci) ?? 0) * (NODE_W + H_GAP) + NODE_W / 2;

    // Draw dependency arcs first (so they appear behind nodes)
    (chunkDependencies ?? [])
      .filter(dep => localPos.has(dep.fromChunkIndex) && localPos.has(dep.toChunkIndex))
      .forEach(dep => {
        const x1 = cx(dep.fromChunkIndex);
        const x2 = cx(dep.toChunkIndex);
        const span = Math.abs(x2 - x1);
        const arcHeight = 30 + span * 0.45;
        const midX = (x1 + x2) / 2;
        const topY = nodeY - arcHeight;

        const path = d3.path();
        path.moveTo(x1, nodeY);
        path.quadraticCurveTo(midX, topY, x2, nodeY);

        svg.append('path')
          .attr('d', path.toString())
          .style('fill', 'none')
          .style('stroke', '#3b82f6')
          .style('stroke-width', 1.5)
          .attr('marker-end', `url(#${markerId})`);

        svg.append('text')
          .attr('x', midX)
          .attr('y', topY - 4)
          .attr('text-anchor', 'middle')
          .style('font-size', '9px')
          .style('fill', '#3b82f6')
          .text(dep.label);
      });

    // Draw chunk nodes
    localChunks.forEach((ci) => {
      const chunk = chunks[ci];
      const surface = chunk.morphemeIndices.map(idx => morphemes[idx].surface_form).join('');
      const headPosLabel = morphemes[chunk.headIndex].pos;
      const isRoot = chunk.link === -1;
      const local = localPos.get(ci) ?? 0;
      const nodeX = H_GAP + local * (NODE_W + H_GAP);

      const g = svg.append('g').attr('transform', `translate(${nodeX}, ${nodeY - NODE_H / 2})`);

      g.append('rect')
        .attr('width', NODE_W).attr('height', NODE_H)
        .attr('rx', 4)
        .style('fill', isRoot ? '#dcfce7' : '#eff6ff')
        .style('stroke', isRoot ? '#16a34a' : '#3b82f6')
        .style('stroke-width', isRoot ? 2 : 1);

      g.append('text')
        .attr('x', NODE_W / 2).attr('y', 14)
        .attr('text-anchor', 'middle')
        .style('font-size', '13px')
        .style('font-weight', 'bold')
        .style('fill', '#1e293b')
        .text(surface.length > 9 ? surface.slice(0, 9) + '…' : surface);

      g.append('text')
        .attr('x', NODE_W / 2).attr('y', 28)
        .attr('text-anchor', 'middle')
        .style('font-size', '9px')
        .style('fill', '#64748b')
        .text(headPosLabel);

      svg.append('text')
        .attr('x', nodeX + NODE_W / 2)
        .attr('y', nodeY + NODE_H / 2 + 14)
        .attr('text-anchor', 'middle')
        .style('font-size', '10px')
        .style('fill', '#94a3b8')
        .text(`文節${local}`);
    });
  };

  // -----------------------------------------------------------------------
  // Export helpers
  // -----------------------------------------------------------------------

  const downloadText = useCallback((filename: string, text: string) => {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const copyCaboCha = useCallback(async () => {
    if (!analysisResult) return;
    const text = toCaboChaFormat(
      analysisResult.morphemes, analysisResult.chunks, analysisResult.sentences);
    try {
      await navigator.clipboard.writeText(text);
      setCopied('CaboCha形式をコピーしました');
    } catch {
      downloadText('cabocha.txt', text);
      setCopied('コピーできなかったためファイルでダウンロードしました');
    }
  }, [analysisResult, downloadText]);

  const morphemeChunkMap = analysisResult
    ? (() => {
        const map = new Map<number, number>();
        analysisResult.chunks.forEach((chunk, ci) => {
          chunk.morphemeIndices.forEach(mi => map.set(mi, ci));
        });
        return map;
      })()
    : new Map<number, number>();

  return (
    <div className="min-h-screen bg-gray-100 py-8">
      <div className="max-w-6xl mx-auto px-4">
        <div className="bg-white rounded-lg shadow-lg p-8">
          <h1 className="text-3xl font-bold text-center text-gray-800 mb-8">
            Japanese Dependency Analyzer
          </h1>
          <p className="text-center text-gray-600 mb-8">
            日本語文章の形態素解析・係り受け解析ツール（CaboCha方式）
          </p>

          {/* Input Section */}
          <div className="mb-8">
            <label className="block text-sm font-medium text-gray-700 mb-2">
              日本語テキストを入力してください（複数文対応）：
            </label>
            <textarea
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              className="w-full h-32 p-3 border border-gray-300 rounded-md focus:ring-blue-500 focus:border-blue-500"
              placeholder="例：今日は良い天気です。"
              disabled={isLoading}
            />
            <div className="mt-2 flex flex-wrap gap-2">
              {EXAMPLES.map(ex => (
                <button
                  key={ex.label}
                  onClick={() => setInputText(ex.text)}
                  className="text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 py-1 px-2 rounded border border-gray-300"
                >
                  {ex.label}
                </button>
              ))}
            </div>
            <button
              onClick={analyzeText}
              disabled={isLoading || !isReady || !inputText.trim()}
              className="mt-4 bg-blue-500 hover:bg-blue-700 disabled:bg-gray-400 text-white font-bold py-2 px-4 rounded"
            >
              {isLoading ? '解析中...' : isReady ? '解析開始' : '辞書読み込み中...'}
            </button>
          </div>

          {/* Results Section */}
          {analysisResult && (
            <div className="space-y-8">
              {/* Summary + export */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="bg-blue-100 text-blue-800 text-sm px-3 py-1 rounded-full">
                  {analysisResult.sentences.length} 文
                </span>
                <span className="bg-blue-100 text-blue-800 text-sm px-3 py-1 rounded-full">
                  {analysisResult.chunks.length} 文節
                </span>
                <span className="bg-blue-100 text-blue-800 text-sm px-3 py-1 rounded-full">
                  {analysisResult.morphemes.length} 形態素
                </span>
                <span className="flex-1"></span>
                <button
                  onClick={copyCaboCha}
                  className="text-sm bg-white hover:bg-gray-50 text-gray-700 py-1 px-3 rounded border border-gray-300"
                >
                  CaboCha形式でコピー
                </button>
                <button
                  onClick={() => downloadText('cabocha.txt', toCaboChaFormat(analysisResult.morphemes, analysisResult.chunks, analysisResult.sentences))}
                  className="text-sm bg-white hover:bg-gray-50 text-gray-700 py-1 px-3 rounded border border-gray-300"
                >
                  CaboCha形式 (.txt)
                </button>
                <button
                  onClick={() => downloadText('analysis.conllu', toCoNLLU(analysisResult.morphemes, analysisResult.chunks, analysisResult.chunkDependencies, analysisResult.sentences))}
                  className="text-sm bg-white hover:bg-gray-50 text-gray-700 py-1 px-3 rounded border border-gray-300"
                >
                  CoNLL-U (.conllu)
                </button>
                <button
                  onClick={() => downloadText('analysis.json', JSON.stringify(analysisResult, null, 2))}
                  className="text-sm bg-white hover:bg-gray-50 text-gray-700 py-1 px-3 rounded border border-gray-300"
                >
                  JSON (.json)
                </button>
                {copied && <span className="text-sm text-green-600">{copied}</span>}
              </div>

              {/* Morphological Analysis Results */}
              <div>
                <h2 className="text-xl font-semibold text-gray-800 mb-4">形態素解析結果</h2>
                <div className="overflow-x-auto">
                  <table className="min-w-full bg-white border border-gray-200">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">表層形</th>
                        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">品詞</th>
                        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">品詞細分類</th>
                        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">活用形</th>
                        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">基本形</th>
                        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">読み</th>
                        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">文節</th>
                      </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                      {analysisResult.morphemes.map((morpheme, index) => (
                        <tr key={index}>
                          <td className="px-4 py-2 whitespace-nowrap text-sm font-medium text-gray-900">
                            {morpheme.surface_form}
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                            {morpheme.pos}
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                            {[morpheme.pos_detail_1, morpheme.pos_detail_2, morpheme.pos_detail_3]
                              .filter(v => v && v !== '*').join(' / ') || '—'}
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                            {morpheme.conjugated_form && morpheme.conjugated_form !== '*' ? morpheme.conjugated_form : '—'}
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                            {morpheme.basic_form}
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                            {morpheme.reading}
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                            {morphemeChunkMap.get(index) ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Bunsetsu Chunks (CaboCha-style) */}
              {analysisResult.chunks && analysisResult.chunks.length > 0 && (
                <div>
                  <h2 className="text-xl font-semibold text-gray-800 mb-4">文節解析結果（CaboCha方式）</h2>
                  <div className="overflow-x-auto">
                    <table className="min-w-full bg-white border border-gray-200">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">文節番号</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">文</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">文節</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">主辞</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">機能語</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">係り先</th>
                        </tr>
                      </thead>
                      <tbody className="bg-white divide-y divide-gray-200">
                        {analysisResult.chunks.map((chunk, i) => {
                          const surface = chunk.morphemeIndices
                            .map(idx => analysisResult.morphemes[idx].surface_form)
                            .join('');
                          const head = analysisResult.morphemes[chunk.headIndex];
                          const func = chunk.funcIndex >= 0
                            ? analysisResult.morphemes[chunk.funcIndex]
                            : null;
                          const isRoot = chunk.link === -1;
                          return (
                            <tr key={i} className={isRoot ? 'bg-green-50' : ''}>
                              <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                                {i}
                              </td>
                              <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                                {chunk.sentenceIndex + 1}
                              </td>
                              <td className="px-4 py-2 whitespace-nowrap text-sm font-medium text-gray-900">
                                {surface}
                              </td>
                              <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                                {head.surface_form}（{head.pos}）
                              </td>
                              <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                                {func ? `${func.surface_form}（${func.pos}）` : '—'}
                              </td>
                              <td className="px-4 py-2 whitespace-nowrap text-sm text-gray-500">
                                {isRoot ? 'ROOT' : `文節${chunk.link}`}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Dependency Graph (per sentence) */}
              <div>
                <h2 className="text-xl font-semibold text-gray-800 mb-4">係り受け関係グラフ（文節単位）</h2>
                <div className="space-y-6">
                  {analysisResult.sentences.map(sentence => (
                    <div key={sentence.index} className="border border-gray-200 rounded-lg p-4 bg-white overflow-x-auto">
                      <div className="text-sm text-gray-600 mb-2">
                        文{sentence.index + 1}：{sentence.text}
                      </div>
                      <svg ref={el => {
                        if (el) svgRefs.current.set(sentence.index, el);
                        else svgRefs.current.delete(sentence.index);
                      }}></svg>
                    </div>
                  ))}
                </div>
              </div>

              {/* Chunk-level Dependency Analysis Results */}
              {analysisResult.chunkDependencies && analysisResult.chunkDependencies.length > 0 && (
                <div>
                  <h2 className="text-xl font-semibold text-gray-800 mb-4">係り受け解析結果</h2>
                  <div className="space-y-2">
                    {analysisResult.chunkDependencies.map((dep, index) => {
                      const fromSurface = analysisResult.chunks[dep.fromChunkIndex].morphemeIndices
                        .map(i => analysisResult.morphemes[i].surface_form).join('');
                      const toSurface = analysisResult.chunks[dep.toChunkIndex].morphemeIndices
                        .map(i => analysisResult.morphemes[i].surface_form).join('');
                      return (
                        <div key={index} className="bg-gray-50 p-3 rounded border">
                          <span className="font-medium text-blue-600">{fromSurface}</span>
                          <span className="mx-2 text-gray-500">→</span>
                          <span className="font-medium text-green-600">{toSurface}</span>
                          <span className="ml-4 text-sm text-gray-600">({dep.label})</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 5W1H Analysis Results */}
              {analysisResult.fiveW1H && (
                <div>
                  <h2 className="text-xl font-semibold text-gray-800 mb-4">5W1H抽出結果</h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {/* Who (誰が) */}
                    <div className="bg-blue-50 p-4 rounded-lg border border-blue-200">
                      <h3 className="text-lg font-medium text-blue-800 mb-2">誰が (Who)</h3>
                      {analysisResult.fiveW1H.who.length > 0 ? (
                        <div className="space-y-1">
                          {analysisResult.fiveW1H.who.map((element, index) => (
                            <div key={index} className="bg-white px-2 py-1 rounded text-sm">
                              <span className="font-medium text-blue-700">{element.text}</span>
                              <span className="ml-2 text-xs text-gray-500">
                                (信頼度: {Math.round(element.confidence * 100)}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-sm text-gray-500">検出されませんでした</div>
                      )}
                    </div>

                    {/* What (何を) */}
                    <div className="bg-green-50 p-4 rounded-lg border border-green-200">
                      <h3 className="text-lg font-medium text-green-800 mb-2">何を (What)</h3>
                      {analysisResult.fiveW1H.what.length > 0 ? (
                        <div className="space-y-1">
                          {analysisResult.fiveW1H.what.map((element, index) => (
                            <div key={index} className="bg-white px-2 py-1 rounded text-sm">
                              <span className="font-medium text-green-700">{element.text}</span>
                              <span className="ml-2 text-xs text-gray-500">
                                (信頼度: {Math.round(element.confidence * 100)}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-sm text-gray-500">検出されませんでした</div>
                      )}
                    </div>

                    {/* When (いつ) */}
                    <div className="bg-purple-50 p-4 rounded-lg border border-purple-200">
                      <h3 className="text-lg font-medium text-purple-800 mb-2">いつ (When)</h3>
                      {analysisResult.fiveW1H.when.length > 0 ? (
                        <div className="space-y-1">
                          {analysisResult.fiveW1H.when.map((element, index) => (
                            <div key={index} className="bg-white px-2 py-1 rounded text-sm">
                              <span className="font-medium text-purple-700">{element.text}</span>
                              <span className="ml-2 text-xs text-gray-500">
                                (信頼度: {Math.round(element.confidence * 100)}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-sm text-gray-500">検出されませんでした</div>
                      )}
                    </div>

                    {/* Where (どこで) */}
                    <div className="bg-orange-50 p-4 rounded-lg border border-orange-200">
                      <h3 className="text-lg font-medium text-orange-800 mb-2">どこで (Where)</h3>
                      {analysisResult.fiveW1H.where.length > 0 ? (
                        <div className="space-y-1">
                          {analysisResult.fiveW1H.where.map((element, index) => (
                            <div key={index} className="bg-white px-2 py-1 rounded text-sm">
                              <span className="font-medium text-orange-700">{element.text}</span>
                              <span className="ml-2 text-xs text-gray-500">
                                (信頼度: {Math.round(element.confidence * 100)}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-sm text-gray-500">検出されませんでした</div>
                      )}
                    </div>

                    {/* Why (なぜ) */}
                    <div className="bg-red-50 p-4 rounded-lg border border-red-200">
                      <h3 className="text-lg font-medium text-red-800 mb-2">なぜ (Why)</h3>
                      {analysisResult.fiveW1H.why.length > 0 ? (
                        <div className="space-y-1">
                          {analysisResult.fiveW1H.why.map((element, index) => (
                            <div key={index} className="bg-white px-2 py-1 rounded text-sm">
                              <span className="font-medium text-red-700">{element.text}</span>
                              <span className="ml-2 text-xs text-gray-500">
                                (信頼度: {Math.round(element.confidence * 100)}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-sm text-gray-500">検出されませんでした</div>
                      )}
                    </div>

                    {/* How (どのように) */}
                    <div className="bg-indigo-50 p-4 rounded-lg border border-indigo-200">
                      <h3 className="text-lg font-medium text-indigo-800 mb-2">どのように (How)</h3>
                      {analysisResult.fiveW1H.how.length > 0 ? (
                        <div className="space-y-1">
                          {analysisResult.fiveW1H.how.map((element, index) => (
                            <div key={index} className="bg-white px-2 py-1 rounded text-sm">
                              <span className="font-medium text-indigo-700">{element.text}</span>
                              <span className="ml-2 text-xs text-gray-500">
                                (信頼度: {Math.round(element.confidence * 100)}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-sm text-gray-500">検出されませんでした</div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {isLoading && (
            <div className="text-center py-8">
              <div className="text-lg text-gray-600">解析処理中...</div>
            </div>
          )}
        </div>
      </div>

      <footer className="text-center text-gray-400 mt-8">
        &copy; 2025 <a href="https://github.com/cyrus07424" target="_blank" rel="noopener noreferrer">cyrus</a>
      </footer>
    </div>
  );
}

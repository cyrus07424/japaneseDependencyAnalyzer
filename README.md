# Japanese Dependency Analyzer (日本語係り受け解析器)

A web-based tool for performing morphological analysis and dependency parsing on Japanese text. This tool provides comprehensive analysis of Japanese sentences with visual dependency graphs.

## Features (機能)

- **Morphological Analysis (形態素解析)**: Break down Japanese text into individual morphemes with detailed grammatical information using kuromoji.js with IPAdic dictionary
- **Dependency Parsing (係り受け解析)**: Analyze grammatical dependencies between bunsetsu (文節) using CaboCha-inspired logic — sentence splitting, compound-noun chunking, and clause-aware head selection (relative clauses, subordinate clauses, quotation, coordination)
- **Multi-sentence Documents (複数文対応)**: Documents are split into sentences first; dependencies never cross sentence boundaries and each sentence has its own root, like real CaboCha output
- **5W1H Extraction (5W1H抽出)**: Extract Who, What, When, Where, Why, and How elements from the text with confidence scores. Noun phrases are expanded through adnominal modifiers (の-phrases and relative clauses) and reason clauses are extracted in full
- **Export (出力形式)**: Copy/download the result in **CaboCha format** (`-f1` style), **CoNLL-U** (Universal Dependencies), or JSON
- **Visual Graph (グラフ表示)**: Interactive dependency relationship visualization using D3.js, one graph per sentence
- **Real-time Analysis (リアルタイム解析)**: Instant analysis results as you type

## Technology Stack

- **Frontend**: Next.js 15.5.3 with React 19
- **Styling**: Tailwind CSS 4
- **Visualization**: D3.js for dependency graphs
- **Language**: TypeScript
- **Analysis Engine**: kuromoji.js with IPAdic dictionary for morphological analysis and custom dependency parsing

## Getting Started

### Prerequisites
- Node.js 18 or higher
- npm or yarn

### Installation

1. Clone the repository:
```bash
git clone https://github.com/cyrus07424/japaneseDependencyAnalyzer.git
cd japaneseDependencyAnalyzer
```

2. Install dependencies:
```bash
npm install
```

3. Run the development server:
```bash
npm run dev
```

4. Open [http://localhost:3000](http://localhost:3000) in your browser

### Production Build

```bash
npm run build
npm start
```

## Usage (使い方)

1. Enter Japanese text in the input textarea (日本語テキストを入力してください)
2. Click the "解析開始" (Start Analysis) button
3. View the results in four sections:
   - **Morphological Analysis Table (形態素解析結果)**: Detailed breakdown of each morpheme
   - **Dependency Graph (係り受け関係グラフ)**: Visual representation of dependencies
   - **Dependency Relations (係り受け解析結果)**: List of all dependency relationships
   - **5W1H Extraction (5W1H抽出結果)**: Extracted Who, What, When, Where, Why, and How elements with confidence scores

## Analysis Features

### Morphological Analysis
- Surface form (表層形): The original word as it appears in the text
- Part of speech (品詞): Grammatical category (noun, verb, adjective, etc.)
- Basic form (基本形): Dictionary form of the word
- Reading (読み): Phonetic reading

### Dependency Analysis
The parser follows CaboCha's two-stage design (bunsetsu segmentation, then
dependency resolution), with rules that use IPAdic sub-categories to
disambiguate particles — e.g. が (格助詞 subject vs 接続助詞 adversative),
と (引用 quotation / 並立助詞 parallel / 接続助詞 conditional), から
(格助詞 source vs 接続助詞 reason), で (格助詞 place/means vs 接続助詞).

Key rules:
- **格関係 (Case Relations)**: Case chunks attach to the nearest following predicate, which makes relative-clause subjects resolve correctly (`私が買った本は…` — 私が→買った)
- **主題 (Topic)**: は-chunks attach to the main predicate of the sentence (`僕は彼が来ると思う` — 僕は→思う)
- **連体修飾 (Adnominal Modification)**: Attributive predicates (relative clauses), の-phrases, adjectives and demonstratives attach to the following noun
- **従属節 (Subordinate Clauses)**: Clauses closed by から/ので (理由), けど/のに (逆接), と/ば/たら (条件), ても (譲歩) attach to the main predicate; て-form chains attach to the next predicate
- **並立・共同 (Coordination)**: 犬と→猫が (parallel list), while comitative 友達と (with a friend) attaches to the main predicate
- **引用 (Quotation)**: Quotative と attaches to a following speech/thought verb (言う・思う・聞く…) when one is present

Chunking follows CaboCha/KNP conventions: adjacent content nouns form one
compound-noun chunk (`係り受け解析ツール`), サ変名詞+する forms one verbal
chunk (`改善する`), prefixes (お/ご) glue to the following word, and 連体詞
(この/大きな) opens its own chunk.

### Known limitations
- The parser is rule-based (CaboCha itself uses a learned SVM model), so
  genuinely ambiguous cases — e.g. some 並立 vs 共同 readings of と, or
  deeply nested relative clauses — can still be resolved incorrectly.
- Zero pronouns (omitted subjects/objects) are not recovered.

## Example

Input: `先生が教室で学生にゆっくり英語を教えました。`

The tool will:
1. Break it into morphemes: 先生, が, 教室, で, 学生, に, ゆっくり, 英語, を, 教え, まし, た, 。
2. Analyze parts of speech for each morpheme
3. Determine dependency relationships between morphemes
4. Extract 5W1H elements:
   - Who (誰が): 先生 (teacher)
   - What (何を): 英語 (English), 教える (teach)
   - Where (どこで): 教室 (classroom)
   - How (どのように): ゆっくり (slowly)
5. Visualize the dependencies in an interactive graph

## Development

### Available Scripts

- `npm run dev` - Start development server with Turbopack
- `npm run build` - Build for production
- `npm run start` - Start production server
- `npm run lint` - Run ESLint
- `npm test` - Run the parser test suite (bunsetsu segmentation, dependency
  resolution, 5W1H extraction, exporters). Test fixtures reproduce actual
  kuromoji/IPAdic output. The test script compiles the analysis modules
  with `tsc` into `.test-build/` (git-ignored) and runs Node's built-in
  test runner against them.

### Project Structure

```
app/
├── analyzer.tsx           # Main analyzer component
├── dependency-parser.ts   # Sentence splitting, bunsetsu segmentation, dependency analysis
├── exporters.ts           # CaboCha format / CoNLL-U exporters
├── five-w1h-analyzer.ts   # 5W1H extraction
├── kuromoji-analyzer.ts   # Kuromoji-based morphological analysis engine
├── types.ts              # TypeScript type definitions
├── layout.tsx            # App layout
├── page.tsx              # Main page
└── globals.css           # Global styles
tests/
└── parser.test.mjs        # Parser / 5W1H / exporter tests
```

## License

This project is licensed under the MIT License.

## Author

Created by [cyrus](https://github.com/cyrus07424)

# 設計注意（DN-GP-1 〜 DN-GP-14）

本書は設計方針ではなく**事故報告**である。
14 項目のうち想像で書かれたものは 1 つもなく、すべて参照実装
（`<reference-impl>`。以下 `packages/…` はそのルート相対）の production で実際に起きたことか、
plan.md が実測知見として確定させたものである。

各項目は次の 3 つを必ず持つ。

1. **規則** — 何をしてよくて何をしてはいけないか
2. **根拠** — 参照実装の `path:line`、または plan.md の節番号
3. **回帰テスト** — このリポジトリで規則を固定しているテストの、**実在する describe / it のタイトル**

3 が無い項目は記録の不備であり、テストを書いて埋めること。

## 一覧

| # | 規則 | 主な根拠 | 固定しているテストファイル |
| --- | --- | --- | --- |
| DN-GP-1 | 落下ブロックはイベント駆動 | `falling-block-maintenance.ts:9-15` | `test/rules.test.ts` / `test/stage-registration.test.ts` |
| DN-GP-2 | 流体はフロンティア上限 | `fluid-tick-budget.ts:5-40` | `test/rules.test.ts` / `test/stage-registration.test.ts` |
| DN-GP-3 | 死因を死亡メッセージまで運ぶ | `physics-stage-health.ts:32-34` | `test/rules.test.ts` |
| DN-GP-4 | このリポジトリは分割しない | plan.md §3.11 / §5.3 | `test/check-dependency-whitelist.test.ts` |
| DN-GP-5 | `after` は制約のみ / 全順序は compose | plan.md §2.3-3 | `test/stage-registration.test.ts` / `test/public-api.test.ts` |
| DN-GP-6 | 再入可能な初期化 | plan.md §3.8 | `test/stage-registration.test.ts` |
| DN-GP-7 | `TimeService` の順序ハザード | plan.md §3.8 | `test/stage-registration.test.ts` |
| DN-GP-8 | `Date.now()` 禁止 | plan.md §4.3 / §5.1-3 | `test/check-dependency-whitelist.test.ts` |
| DN-GP-9 | 1 ルール 1 ファイル、しかし 1 stage | plan.md §3.11 | `test/stage-registration.test.ts` |
| DN-GP-10 | `Ref.modify` で TOCTOU 回避 | plan.md §3.8 | （現状はコードレビュー規範。§DN-GP-10 参照） |
| DN-GP-11 | ブロックの読み書きは全域。`ChunkNotLoaded` は air ではない | mc-worldgen `docs/public-api.md` §6-3 | `test/vertical-slice.test.ts` |
| DN-GP-12 | 設置は read-then-write。置ける / 置けないは kernel の能力に訊く | `block-service-place-load.ts:48-58` | `test/place-block.test.ts` |
| DN-GP-13 | 掘って出るものは kernel の表が決める。乱数の側だけがここ | kernel audit §6-9 / `block-service.config.ts:192-197` | `test/block-loot.test.ts` |
| DN-GP-14 | Absorption は軽減後（防具 → Resistance）のダメージから残量を先に引き、残量 0 でも効果を継続する | `packages/entity/domain/player-health-resolution.ts` / `packages/entity/application/health-service.ts` | `test/absorption.test.ts` / `test/entities-stage-enchantment-coverage.test.ts` |

---

## DN-GP-1 落下ブロックはイベント駆動

**規則**: 砂・砂利の落下は、ブロックが変化した位置を起点とするキューで処理する。
**「ロード済みチャンクを走査する」関数を書かない。**

### 根拠

参照実装は当初、メンテナンス tick ごとに全ロード済みチャンクを走査して支えを失った砂・砂利を探していた。
修正時に自分で書き残したコメントが `packages/world/application/falling-block-maintenance.ts:9-15` にある。

> Falling blocks are primarily EVENT-driven (chunks whose blocks changed since the last tick,
> via the frame's dirty-chunk map); the sweep exists only to catch mutation paths that bypass
> that map (e.g. fluid updates). Scanning every loaded chunk every tick — the previous behaviour
> — cost **~7M+ block reads per 16-48ms maintenance tick (~40% of the main thread while exploring)**;
> two chunks per tick is ~0.05ms.

コストは O(chunks × blocks) で、**何も動いていなくても同じだけ払う**。
探索中はメインスレッドの約 4 割がこれに消えていた。

per-tick 上限は `packages/world/domain/falling-block.ts:7` の `FALLING_BLOCK_MAX_PER_TICK = 32`。
このリポジトリの `FALLING_BLOCK_MOVES_PER_TICK` は同値である。
上限があることで、砂漠の下での TNT 爆発のような病的なイベントバーストが、
フレームスパイクではなく**数 tick に広がる目に見えるカスケード**に変わる。

カスケードの継続には別の仕組みが要る。落下する柱は 1 tick に 1 セルしか沈まないので、
移動先を次の tick に再検査しなければ砂が 1 セル手前で止まる。
参照実装はこれのために `pendingCoordKeysRef` を持っていた（`falling-block-maintenance.ts:24-27`）。
このリポジトリの `settled()` がその機構で、粒度はチャンクではなく位置である。

### 構造的な防御

このリポジトリの `domain/falling-block.ts` には**「世界を走査する」関数が 1 つも無い**。
仕事がキューに入る経路は `disturb` だけ、取り出す経路は `takeBatch` だけである。
つまり参照実装の間違いは「うっかり」では再現できない — 存在しない関数を呼ぶ必要がある。

これがこのリポジトリでの防御の基本形である。規律ではなく形で防ぐ。

**ストアを配線しても形は変わっていない。** `gameplay:entities` は `ChunkStore` を持つが、
`loadedCoords` も `load` も呼ばず、**ダーティチャンネルを購読もしない**。
購読は一見すると正しく見える（参照実装のコメント自身が dirty-chunk map を出発点と呼んでいる）が、
チャンク座標は「そのチャンクのどのセルが動いたか」を答えないので、
購読から仕事を作るには結局チャンクの中を全部見ることになる — それが O(chunks × blocks) の再来である。
mc-worldgen 側もこの分担を記録している（`docs/public-api.md` §6-5:
「位置粒度の追跡は mx-gameplay の `FallingBlockQueue` が既に private に持っており、2 つは合成する」）。
チャンク粒度のチャンネルは**再メッシュする側**（mc-render の chunk-sync）のものである。

`test/vertical-slice.test.ts` の
`REGRESSION: an idle frame does not touch the store at all (the O(chunks × blocks) scan is gone)` が
これをストア呼び出し回数（reads 0 / writes 0）で固定している。
「何も変わらなかった」ではなく「**1 回も見なかった**」を assert しているのが要点で、
全走査して何も見つけないコードは前者を満たしてしまう。

### 回帰テスト

`test/rules.test.ts`、describe:
**`falling blocks: the O(chunks × blocks) full scan must not come back`**

| it |
| --- |
| `` REGRESSION: an untouched world produces no work, because work only enters through `disturb` `` |
| `REGRESSION: one tick applies at most FALLING_BLOCK_MOVES_PER_TICK moves` |
| `` REGRESSION: `settled` re-queues a destination so a column keeps cascading without an external event `` |
| `re-disturbing a pending position keeps its original queue position, so a hot spot cannot starve the queue` |
| `a zero or negative budget takes nothing rather than throwing or taking everything` |
| `disturb does not mutate the queue it was given` |

`test/stage-registration.test.ts`、describe `stage behaviour`:

| it |
| --- |
| `REGRESSION: an idle tick does no falling-block work at all (the O(chunks × blocks) scan is gone)` |
| `REGRESSION: a burst of disturbances is spread across ticks by the per-tick move budget` |
| `takeBatch preserves disturbance order, which is what makes a scenario test an oracle` |

最初の 2 本は同じ規則を**単体**と **stage 経由**の両方で押さえている。
stage 側があるのは、`domain/` が正しくても `run` の中で全走査を書けてしまうからである。

`domain/falling-block.ts` の冒頭コメントもこの 2 本を名指ししている。
規則とテストの対応を**コード側にも**書いておくのは、テストを消す変更が
「なぜこのテストがあるのか」を読まずに通ってしまうのを防ぐためである。

---

## DN-GP-2 流体はフロンティア上限

**規則**: 流体伝播は**フロンティア**（近傍が変化したセル）だけを対象にし、
1 tick あたりの処理数に**ハード上限**を置く。水と溶岩は 1 つの予算を分け合う。

### 根拠

plan.md §3.11:

> 流体伝播はフロンティアサイズに上限（O(frontier)/tick が **37〜55倍**の性能改善をもたらした）

参照実装は同じ数字を反対側から記録している。
`docs/reference/shipping-readiness-2026-07-10.md:51`（2026-07-10 の CDP プロファイリング結果）:

> Fluid simulation event-driven rework: **37–55× on its hot path**.

改善に効いた考えは 2 つあり、このリポジトリは両方を再現している。

1. 全流体セルではなく**フロンティア**を回す。
2. フロンティアを **tick ごとに打ち切る**。水と溶岩が予算を共有するので、
   溶岩の大流出が水の伝播を飢えさせることも、その逆も起きない。

### 予算配分は参照実装の逐語再現

`packages/world/application/fluid-tick-budget.ts:5-40` の `splitBudget` が原本である。
:13-17 のコメントが意味を明示している。

> Single classification pass instead of separate filter/filter/filterMap sweeps + take/appendAll
> intermediates. Semantics are unchanged: **water takes up to half the budget, lava fills the
> remainder (only when its tick is active), and when lava's tick is inactive its frontier keys
> are retained for the next tick.**

セマンティクスは 3 つ。

| | 参照実装 | このリポジトリ |
| --- | --- | --- |
| 水は予算の**半分まで** | `:25-26` `halfBudget = Math.floor(budget / 2)` / `waterSliceLen = Math.min(water.length, halfBudget)` | `splitBudget` の `waterSliceLength` |
| 溶岩は**残りを埋める**（自分の tick が有効なときだけ） | `:27-28` `lavaAvail = lavaTickActive ? lava.length : 0` / `lavaSliceLen = Math.min(lavaAvail, budget - waterSliceLen)` | `lavaAvailable` / `lavaSliceLength` |
| 溶岩の tick が無効なとき、フロンティアは**捨てずに保持** | `:34-37` `if (!lavaTickActive) { … carryOver に残る }` | `carryOver` |

**間違えやすいのは 3 番目である。** 捨てても何も落ちない。型エラーも例外も出ない。
症状は数分後にプレビューで現れる — **溶岩湖の縁が直線になる**。
流れの途中で止まった溶岩は、そこから先に広がる理由をもう持っていないからである。

このリポジトリでは `splitBudget`（何を評価するか）と `carryOver`（何を次に持ち越すか）を
**別関数に分けてある**。2 つの答えは行き先が違う（前者は伝播ルール、後者は stage の状態）。
1 つの戻り値に融合すると、参照実装と同じく片方だけ使って片方を落とす経路ができる。

### 既知の限界（silently「修正」しないこと）

**水だけのフロンティアは、予算の半分しか使わない。** 水は常に `floor(budget / 2)` で頭打ちなので、
溶岩が 0 本でも空いた半分は使われない。

これは参照実装のセマンティクスの逐語再現であり、**望ましい挙動として記録しているのではない**。
直すなら測定してから直す。憶測で「もったいないから空きを水に回す」と変えると、
37〜55 倍を出した実測条件から静かに外れる。

このことは `test/rules.test.ts` の
`water takes the whole budget when there is no lava, rather than leaving half of it idle` に
コメントつきで記録してある。**このテストのタイトルは願望であり、assertion（`toHaveLength(32)`、予算 64）は
現実である。** 食い違いは意図的で、タイトルが「いつか直したいこと」、assertion とコメントが
「今そうなっていること」を示す。将来ここを変えるときは、タイトルではなく測定を根拠にすること。

### 回帰テスト

`test/rules.test.ts`、describe:
**`fluids: the frontier budget that bought 37–55×`**

| it |
| --- |
| `REGRESSION: work never exceeds the budget, however large the frontier grows` |
| `REGRESSION: lava cannot starve water — water is guaranteed half the budget` |
| `water takes the whole budget when there is no lava, rather than leaving half of it idle`（**既知の限界の記録**） |
| `REGRESSION: an inactive lava tick RETAINS the lava frontier instead of dropping it` |
| `carryOver returns exactly the cells that were not evaluated` |
| `a zero budget evaluates nothing and loses nothing` |

`test/stage-registration.test.ts`、describe `stage behaviour`:

| it |
| --- |
| `REGRESSION: lava keys survive the ticks on which lava is not scheduled` |

なお `LAVA_TICK_INTERVAL = 4` と `DEFAULT_FLUID_FRONTIER_BUDGET = 64` は**暫定値**である。
上限が存在することが荷重を担っている部分で、数字はつまみである。出荷値は流体プレビューで測って決める。

---

## DN-GP-3 死因を死亡メッセージまで運ぶ

**規則**: ダメージは必ず死因を伴う。`Damage.cause` は **required** であり、
量だけを受け取るオーバーロードを作らない。

### 根拠

plan.md §3.11:

> 死因はドロップせず死亡メッセージまで運ぶ（参照実装では全死亡が「You died.」になるバグがあった）

参照実装の事後記録が `packages/app/application/frame/stages/physics-stage-health.ts:32-34` にある。

> Forward the cause: survival effects (lava/fire/drowning/…) pass one and the death screen
> renders it — **a (amount)-only closure silently dropped every cause and made all deaths read
> as the generic "You died."**

### このバグの形

見るべきはバグの**形**である。

- 何もクラッシュしていない。
- 型に違反していない。
- テストが 1 本も落ちていない。

起きたのは、中間ヘルパが `(amount: number) => …` として書かれ、**省略可能な引数が呼び出し境界で消えた**ことだけである。
その結果、`packages/entity/domain/player-damage-cause.ts:31` の `generic: 'You died.'` が全死亡で採用され、
`packages/presentation/menu/death-screen-dom.ts:35` が常にその 1 文を描いた。

省略可能な引数は、消えても誰も何も言わない。これが再発防止を規律に頼れない理由である。

### 構造的な防御

`domain/death-cause.ts` の防御は 3 点。

1. `cause` は `Damage` の**必須フィールド**。
2. 体力を減らす経路は `applyDamage` **だけ**。
3. 量だけを取るオーバーロードが**存在しない**。

参照実装のバグをここで書くには、引数を忘れるのでは足りず、**型からフィールドを削除する**必要がある。

### 死因は「とどめの一撃」だけを記録する

溶岩に落ちたプレイヤーは、まず落下ダメージを、次に燃焼ダメージを受ける。
メッセージが名指しすべきは実際に殺したほうである。

参照実装の `packages/entity/application/health-service.ts:82`:

```typescript
lastDeathCause: justDied ? Option.some(cause) : s.lastDeathCause,
```

`justDied`（生きていた → 体力 0）への遷移時にだけ書く。このリポジトリの `applyDamage` も同じで、
加えて**死体への追撃は無視する**（クリーパーが二度目に当たっても死亡メッセージは書き換わらない）。

### 回帰テスト

`test/rules.test.ts`、describe:
**`death: "You died." must not be the only message the game can print`**

| it |
| --- |
| `REGRESSION: a fatal lava blow reports lava, not the generic fallback` |
| `REGRESSION: every non-generic cause has its own message` |
| `REGRESSION: only the killing blow sets the cause, so falling into lava reports lava` |
| `REGRESSION: damage to an already-dead player does not rewrite the death message` |
| `a living player has no death message` |
| `a hand-built dead Vitals with no recorded cause still gets a message rather than nothing` |
| `health never goes below zero and negative damage never heals` |

`generic` は正当な死因である（`/kill`、原因不明の defect）。
「本当の死因を失った」の代用ではないので、テストは**他の 10 個が `generic` に落ちないこと**を assert する。

最後から 2 番目は `deathMessage` の `?? 'generic'` を固定している。
`applyDamage` は必ず死因を記録するのでこの経路は到達不能に見えるが、
オブジェクトリテラルからは到達できる（QA API、セーブのマイグレーション、テスト）。
**文章が 1 つも出ない死亡画面は、汎用の 1 文が出るより悪い**ので、全域関数として閉じてある。

---

## DN-GP-4 このリポジトリは分割しない

**規則**: `mx-gameplay` を採掘 / 農業 / 戦闘などのリポジトリに分けない。

### 根拠

plan.md §3.11:

> このリポジトリは変更頻度が最も高くなる（参照実装で **200 commits/3ヶ月**）。
> さらなる分割（採掘/農業/戦闘の個別リポジトリ化）はしない —
> **共通のstage契約を共変更する一枚岩であり、狭い界面が存在しない**

plan.md §5.3（採らない細分化の確定表）:

> | mx-gameplay のさらなる分割 | 共通の stage 契約を共変更する一枚岩。自己完結だったレッドストーンは分離済みで、残りに狭い界面がない |

論拠の詳細は [responsibility.md](./responsibility.md) §5 に展開してある。要点は、
分割の是非を決めるのは規模ではなく**界面の狭さ**だということ。
`mx-redstone` は電力グラフという自己完結した内部を持っていたので分けられた（plan.md §3.12）。
採掘と農業の間にはその境界が無い。

### 帰結

分割で逃げられない以上、境界の維持は**ゲート**に任せるしかない。
`test/check-dependency-whitelist.test.ts` の冒頭コメントがこう書いている。

> A repository that changes constantly and is never allowed to split is precisely the one that
> will grow an import it should not have, so these assertions matter more here than anywhere else.

### 回帰テスト

`test/check-dependency-whitelist.test.ts` 全体（17 本）。特に:

| describe | it |
| --- | --- |
| `mx-gameplay dependency policy` | `declares exactly the parents plan.md §3.11 gives it: sim, worldgen, audio` |
| `§2.3-1: zero dependency edges between experience modules` | `REGRESSION: no experience module names another experience module in the graph` |
| `§2.3-1: zero dependency edges between experience modules` | `REGRESSION: importing mx-redstone, mx-ui or mx-multiplayer is rejected outright` |
| `no transitive closure` | `REGRESSION: mx-gameplay may NOT import mc-physics just because mc-sim does` |
| `no transitive closure` | `REGRESSION: mc-save and mc-meshing are equally out of reach` |
| `§2.3-2: mc-playground-kit is devDependency-only` | `` REGRESSION: `stages/` counts as shipped source, not as tooling `` |
| `the roster, read from the seat of another repository` | `REGRESSION: seated in mx-ui, importing mx-gameplay is rejected — the zero-edge rule is symmetric` |

最後の 1 本は**規則が対称であること**を確かめている。
こちらが兄弟を import しないだけでは足りず、兄弟からこちらも import できない必要がある。
自分の席からは自分の行しか検査されないので、`PolicyView` を差し替えて他リポジトリの席から読む
（[testing.md](./testing.md) §2-3）。

---

## DN-GP-5 `after` は制約のみ / 全順序は mc-compose

**規則**: `StageRegistration.after` は**順序制約の宣言だけ**である。
自分の絶対位置を主張しない。順序を解決する関数をここに公開しない。

### 根拠

plan.md §2.3-3:

> **stage 実行順序表は compose が唯一所有する。** 各モジュールは順序制約（`after`）を宣言するだけで、
> 全順序は compose が解決する

理由は単純で、モジュールは他のモジュールを見られないので、
自分が全体の何番目であるべきかを**正しく決められない**。決めれば必ず間違える。

### 文字列という穴

`after` に書くのは `StageId` = 文字列である。したがって

```typescript
after: [StageId('ui:hud-sync')]
```

は **import を 1 つも作らない**。`pnpm check:deps` は通る。
それでいて `mx-gameplay` のフレーム位置は `mx-ui` の存在に結びついている。
コンパイラにも import ゲートにも見えない依存が 1 本増えた状態である。

だから `stages/stage-ids.ts` は、このリポジトリが書き下ろす `StageId` を**全部 1 ファイルに集めて**いる。
`GAMEPLAY_STAGE_IDS`（所有するもの）と `UPSTREAM_STAGE_IDS`（他人を名指しするもの）に分かれており、
「`mx-gameplay` は何の後ろで走ると主張しているのか」を**一度に読める**ようにしてある。
散らばっていたらレビューは不可能である。

宣言が最小である理由（`sim:physics` 1 本だけ）は [public-api.md](./public-api.md) §4。

### 回帰テスト

`test/stage-registration.test.ts`、describe:
**`§2.3-1 zero edges between experience modules`**

| it |
| --- |
| `` REGRESSION: no `after` edge names another experience module, so mx-gameplay cannot be ordered against mx-redstone/mx-ui/mx-multiplayer `` |
| `REGRESSION: every declared upstream stage belongs to a foundation repository, never to a sibling` |

describe: **`§2.3-3 the total order belongs to mc-compose`**

| it |
| --- |
| `` REGRESSION: this repository exposes no way to resolve a total order — only `after` constraints `` |
| `the declared constraints form the §4.2 skeleton fragment gameplay is responsible for` |
| `` a consumer that ignores the array order and honours only `after` still gets a legal schedule `` |
| `StageId rejects a blank id, so a stage cannot register itself as an unnameable vertex` |

1 本目は各 stage のキーが `['after', 'id', 'run']` **ちょうど**であることを assert する。
将来 `priority` / `index` を足そうとすれば、そこで止まる。
3 本目は配列を逆順にすると制約が満たされなくなることを示す — **配列順は順序ではない**ことの証明である。

`test/public-api.test.ts`、describe **`public API surface`**:

| it |
| --- |
| `REGRESSION: exports nothing that would let a consumer resolve a total stage order` |

`sortStages` / `stageOrder` / `totalOrder` / `framePipeline` / `runFrame` がバレルに現れないことを assert する。
registration の**形**を見る上の 1 本目とは別の面 — **モジュールの表面**を見ている。
`sortStages()` は `StageRegistration` を 1 つも変えずに追加できてしまうので、
形の検査だけでは止まらない。

---

## DN-GP-6 再入可能な初期化

**規則**: フレーム状態はシングルトンにしない。`makeGameplayFrameState` は **Effect** であり、
呼ぶたびに独立した状態を返す。

### 根拠

plan.md §3.8:

> **ゲームループ・自動保存は `forkDaemon`**（スコープ非依存）+ 明示 `stop()`。
> **参照実装では2周目ワールドのデッドロック/やり残しfiberが最大級のバグ源だった。**
> アプリスコープのシングルトンは**再入可能な初期化**を最初から

2 周目のワールドロードが 1 周目の fiber と Ref を引き継ぎ、デッドロックする。
参照実装で最大級のバグクラスだった。

このリポジトリでは症状はもっと地味に出る。
プレビューを 2 つ同時に立ち上げると、両者が同じ流体フロンティアを共有する。
片方でバケツをこぼすと、もう片方の世界に溶岩が流れる。

### 実装

```typescript
export const makeGameplayFrameState: Effect.Effect<GameplayFrameState> = Effect.gen(function* () { … })
```

定数ではなくファクトリである。2 つのプレイグラウンド、あるいはテストと本番ゲームが、
それぞれ自分の状態を持てる。後から再入可能にするより最初からのほうが安い。

### 回帰テスト

`test/stage-registration.test.ts`、describe `stage behaviour`:

| it |
| --- |
| `each call to makeGameplayFrameState yields independent state (re-entrant initialisation)` |

---

## DN-GP-7 時刻は mc-sim のもの。ここに残るのは「時刻に対するルール」だけ

**規則**: このリポジトリは時刻を**持たない**。
`domain/day-night.ts` は 1 日の位置（`[0, 1)` の分数）を引数に取る**全域関数だけ**を持ち、
`Ref` も既定の日長も順序制約も持たない。

### 根拠

plan.md §2.3-1（基盤 = 名詞、体験 = 動詞）と、`stages/registration.ts` のヘッダが名指ししている判定手順:

> `Ref` がここに属するかの判定: **セーブファイルがそれを要るか。** 要るなら mc-sim 経由で mc-save のものである。

plan.md §3.8:

> `TimeService`: `setDayLength()` が tick 分母を変えるため、必ず `setDayLength → setTimeOfDay` の順

**この順序ハザードは mc-sim のものである。** 絶対 tick カウンタと分母という表現も、
`setDayLength → setTimeOfDay` の順序規則も、`configureDay` というその封じ込めも、
`mc-sim/domain/time-of-day.ts` にある。**ここには何も無い。**

### この規則は一度破られていた（実測）

`stages/registration.ts` は `timeOfDaySecs` と `dayLengthSecs` の `Ref` を持ち、
`gameplay:time-weather` stage で進めていた。既定の日長は `DEFAULT_DAY_LENGTH_SECS = 1200` で、
**mc-sim の 400 と食い違っていた**。

- セーブファイルは時刻を要る。したがって判定手順により、これは最初から名詞だった。
- mc-sim は既にそれを所有していた。**2 人目の所有者が現れただけ**である。
- 「今何時か」に 2 つの答えがあり、セーブされるのは mc-sim の答えだけなので、
  食い違いはワールドロードで空が飛ぶ形で出る。
- `stages/registration.ts` のヘッダも `docs/architecture.md` §3 も、当時から
  「mc-sim が所有する」と書いていた。**コードだけが違っていた。**

これは DN-GP-1 / DN-GP-3 と同じ手口の裏返しである。あちらは「規則を守るより規則が不要な形を選ぶ」、
こちらは「所有者を 2 人にするより 1 人にする」。

### 残ったもの: `domain/day-night.ts`

```typescript
export const DAWN_FRACTION = 0.25
export const NOON_FRACTION = 0.5
export const DUSK_FRACTION = 0.75
export const TWILIGHT_BAND = 0.05

export type DayPhase = 'night' | 'dawn' | 'day' | 'dusk'

export const isNight = (timeOfDay: number): boolean =>
  timeOfDay < DAWN_FRACTION || timeOfDay > DUSK_FRACTION
export const dayPhase = (timeOfDay: number): DayPhase
export const hostileSpawnsAllowed = (timeOfDay: number): boolean   // isNight の名前付き別名
```

**保持する派生値が無いので、stale になり得る値が存在しない。**
どのリポジトリとも同期する必要が無く、永続化するものも無く、呼び出し順の制約も無い。

`timeOfDay` の規約は mc-sim のものである: **0 が真夜中**、0.25 が夜明け、0.5 が正午、0.75 が日没。
`isNight` はその規約のもとで「0/1 境界を中心とする半日」になる。

`TWILIGHT_BAND` は **`isNight` が参照しない**。薄明は空の色とフォグの演出上の区別であって、
スポーンの区別ではない。両者を分けてあることが、
「空のグラデーションを調整したら Mob の出現時刻が変わった」を止めている。

`hostileSpawnsAllowed` が `isNight` の別名で、独立した 2 本目の述語ではないのも意図的である。
参照実装のデスループ（新規ワールドが真夜中スポーンし、昼に消えない敵対 Mob がリスポーン地点に居座る）は、
呼び出し側が自前の比較をインライン展開した結果である。

### 回帰テスト

`test/day-night.test.ts`:

| it |
| --- |
| `exports only functions and plain numbers — no Ref, no factory, no mutable cell` |
| `REGRESSION: every function is a pure function of its argument — repeat calls agree` |
| `REGRESSION: the answer at an hour does not depend on which hours were asked first` |
| `REGRESSION: takes a fraction of the day, so no day length is duplicated here` |
| `is the half of the day centred on the 0/1 boundary, exactly as mc-sim computes it` |
| `gates hostile spawning on exactly the same predicate, never on a re-derived one` |
| `names dawn, day, dusk and night at the hours they belong to` |
| `never disagrees with isNight, so widening twilight cannot move the spawn gate` |

`test/stage-registration.test.ts`、describe `stage behaviour`:

| it |
| --- |
| `REGRESSION: the frame state holds no time of day and no day length` |
| `REGRESSION: every Ref in the frame state is frame-local scratch, not saved state` |
| `a stage tolerates dt = 0, because a frame may be scheduled twice inside one clock tick` |

`test/public-api.test.ts`:

| it |
| --- |
| `REGRESSION: exports no day-length default and no way to advance the clock` |

最後の 1 本は `DEFAULT_DAY_LENGTH_SECS` / `advanceTimeOfDay` / `setDayLength` / `setTimeOfDay` /
`timeOfDay` がバレルに**現れない**ことを assert する。
2 人目の所有者は、公開面に名前が生えるところから始まる。

### 天候は同じ問いで、**違う答え**になった

`domain/weather.ts` が 2 つ目の名詞である。同じ検査（セーブファイルが要るか）を掛けると
`WeatherState.remainingSecs` は**要る** —— 参照実装は `world-metadata-model.ts:43` で
ワールドと一緒に直列化している。時刻と同じなら、ここに `Ref` を置いてはいけない。

**違うのは「2 人目になるのか、1 人目になるのか」である。**
時刻には mc-sim という所有者が既にいて、`timeOfDaySecs` はその**複製**だった。
天候には所有者が**1 人もいない** —— mc-sim には `TimeService` があり、
`grep -ri weather` はドキュメント 3 行（stage の名前）しか返さない。サービスも、ドメインも、状態も無い。

だから `Ref` を置けば複製ではなく**最初の 1 つ**になる。それは複製より悪い:
複製は 2 つが食い違った日に自分から名乗り出るが、間違ったリポジトリにいる**唯一の所有者**は名乗り出ない。

採った形は当時の `minedItems`（現 `leftoverItems`）と同じ**受信箱 + 送信箱**である。stage はこのフレームの天候を読み、
ルールに「何になるか」を訊き、答えを送信箱に置く。書き戻すのは所有権を持つ側で、
プレビューとテストではホスト役がその往復をやる。**このファイルのどの `Ref` も自分では進まない** ——
`weather` を書くコードはこのリポジトリに 1 行も無く、`weatherAdvanced` は 1 フレーム分の送信箱である。

| it（`test/weather.test.ts`） |
| --- |
| `REGRESSION: no stage advances the weather inbox — the host owns the round trip` |
| `REGRESSION: a frame that only counts down leaves the generator where it found it` |
| `advanceWeather is a total function — the same inputs give the same output` |
| `fast-forward: two hours of frames walk the transition graph, reproducibly` |

`test/public-api.test.ts` の
`REGRESSION: exports the weather RULE and no way to store the weather` が、
`WeatherService` / `setWeather` / `getWeather` がバレルに現れないことを assert する。
参照実装にはその 3 つが全部ある（`packages/game/application/weather-service.ts`）。
**あれは状態の側であって、ルールの側ではない。**

---

## DN-GP-8 `Date.now()` 禁止

**規則**: `Date.now()` / `new Date()` / `performance.now()` を書かない。
時刻は注入された Clock Port から取る。

### 根拠

plan.md §4.3:

> クロック Port — 決定論・fast-forward の要。**`Date.now()` 直接参照禁止**

plan.md §5.1-3（初日から焼き込むもの）:

> **クロック注入による決定論**。全シミュレーションが fast-forward 可能

このリポジトリにとっては死活問題である。昼夜サイクル、流体の tick 間隔、Mob のクールダウン —
時間を読むものが多く、壁時計を 1 箇所でも直読みすると、
**そこから先のシナリオテストが実時間でしか走らなくなる**。「1 ゲーム日を回して天候を assert」が 20 分かかる。

### oxlint では表現できない

oxlint 0.12 は `no-restricted-syntax` も `no-restricted-properties` も実装していない。
`no-restricted-globals` は `oxlint --rules` の一覧に出るが**実装されていない**
（0.12.0 で実測確認済み。3 ルールすべてを設定した状態でも `Date.now()` を含むファイルの診断が 0 件）。

そのため禁止は `scripts/check-dependency-whitelist.ts` 側で実装してある。
コメント・文字列リテラル・正規表現リテラルの中身はマスクされるので誤検知しない。
`.oxlintrc.json` にはこの経緯がコメントで残してあり、`no-restricted-globals` の行も
「意図の表明として、かつ oxlint が実装した日のために」置いてある（0.12 では不活性）。

oxlint が該当ルールを実装したら `.oxlintrc.json` へ移し、スクリプトの time-source セクションを消す。

### 回帰テスト

`test/check-dependency-whitelist.test.ts`、describe:
**`§4.3: the clock is injected, never read from a global`**

| it |
| --- |
| `REGRESSION: Date.now(), new Date() and performance.now() are all rejected` |
| `a mention of Date.now() inside a comment or a string is not a violation` |

2 本目が重要である。誤検知するゲートは無効化されるので、
**マスク処理そのものを固定しておかないとゲートが長生きしない。**

---

## DN-GP-9 1 ルール 1 ファイル、しかし 1 stage 登録

**規則**: ルールは 1 本 1 ファイルに分ける。**stage 登録は増やさない。**

### 根拠

plan.md §3.11:

> **内部構成**: 参照実装の interaction-*.ts（40ファイル）の粒度を維持 — **1ルール1ファイル**。
> stage登録は `StageRegistration` で宣言

実測（2026-07-26、`wc -l`）: `packages/app/application/frame/stages/interaction-*`（サブディレクトリ含む、非テスト）は
**40 ファイル / 3,317 LOC**。詳細は [porting.md](./porting.md)。

### 2 つの粒度は別物

| 粒度 | 誰のためか | 単位 |
| --- | --- | --- |
| ファイル | **レビュー** | 1 ルール（破壊 / 設置 / バケツ / 火打石 / 弓 / 農業 / ハサミ / …） |
| stage 登録 | **合成** | 1 責務（`gameplay:interactions`） |

`mc-compose` が見るのはフレーム契約であり、責務ごとに 1 つずつ見えるべきである。
40 個の `StageRegistration` を渡したら、compose の順序表は 40 行の順序制約を解く羽目になる。
それは compose に `mx-gameplay` の内部構造を漏らしている。

逆に 1 ファイルに 40 ルールを詰めれば、変更頻度 200 commits/3 ヶ月のリポジトリで
毎回コンフリクトする 3,000 行のファイルができる。

**多数のファイル、1 つの登録。** これが両方を満たす唯一の形である。
`stages/stage-ids.ts` の `interactions` のコメントに同じことが書いてある。

### 回帰テスト

`test/stage-registration.test.ts`、describe `§2.3-3 the total order belongs to mc-compose`:

| it |
| --- |
| `the declared constraints form the §4.2 skeleton fragment gameplay is responsible for` |

このテストは stage id の配列が
`[interactions, entities, fluids, timeWeather]` の **4 本ちょうど**であることを assert する。
41 本目のルールを足したときに登録が 5 本目に増えていたら、ここで落ちる。

---

## DN-GP-10 `Ref.modify` で TOCTOU 回避

**規則**: `Ref` の read-modify-write を `Ref.get` → `Ref.set` の 2 段で書かない。
`Ref.modify` / `Ref.update` / `Ref.updateAndGet` を使う。

### 根拠

plan.md §3.8、Effect 規約の実測知見:

> Effect規約: ブランデッドコンストラクタ必須、**`Ref.modify` で TOCTOU 回避**、
> `Effect.catchAllCause`（defect をログに出す）

get してから set するまでの間に別の fiber が同じ `Ref` を書けば、その書き込みは消える。
このリポジトリの `Ref` は落下ブロックのキューと流体フロンティアで、
どちらも「イベントで足され、tick で取り出される」形をしているので、
まさに複数の書き手が同時に触る位置にある。何かが `fork` した瞬間に競合する。

### 実装

`stages/registration.ts` の `gameplay:entities` はこう書かれている。

```typescript
run: () =>
  Effect.gen(function* () {
    const batch = yield* Ref.modify(state.fallingBlocks, (queue) => {
      const { batch: taken, rest } = takeBatch(queue)
      return [taken, rest] as const
    })
    if (batch.length === 0) {
      return
    }

    const { destinations } = yield* applyFallingBlocks(store, batch)

    if (destinations.length > 0) {
      yield* Ref.update(state.fallingBlocks, (queue) => settled(queue, destinations))
    }
  }),
```

`takeBatch` が「取り出したバッチ」と「残りのキュー」の両方を返す形になっているのは、
`Ref.modify` の `(a) => [b, a]` シグネチャにそのまま乗せるためである。
API の形が正しい書き方を誘導している。

**ブロック書き込みが入っても 2 段にはならなかった。** 取り出しは `Ref.modify` の 1 手、
書き戻しは `Ref.set` ではなく **`Ref.update`** である。ストアを触っている間に別のルールが
`disturb` した位置は、`set` なら消えるが `update` なら残る。
「read してから write するまでに間が空く」形は、ここでは**間に I/O が入った分だけ危険度が上がっている**。

`gameplay:interactions` の受信箱も同型で、`Ref.get` → `Ref.set` ではなく `Ref.getAndSet` で drain する。
入力を書くのはこの fiber ではないので、2 段に割れば「フレーム中に届いた要求」が痕跡なく消える。

`gameplay:fluids` の tick カウンタも `Ref.updateAndGet` を使う。

### 回帰テスト

**現状、この規則を直接固定しているテストは無い。** コードレビュー規範である。

TOCTOU は単一 fiber のテストでは再現しない — 落ちるのは並行実行下だけで、
それを決定論的に踏むにはスケジューラの介入点を握る必要がある。

`REGRESSION: a burst of disturbances is spread across ticks by the per-tick move budget`
（`test/stage-registration.test.ts`）が間接的に効いている。
`Ref.get` → `Ref.set` に書き換えても単体では通ってしまうので、これは防御ではなく足場である。

実装が進んで stage が本当に並行に走るようになった時点で、
`Effect.all` で `disturb` を並行発行して総数を assert するテストを足すこと。
そこで初めて `Ref.modify` かどうかが観測可能になる。

---

## DN-GP-11 ブロックの読み書きは全域。`ChunkNotLoaded` は air ではない

**規則**: `ChunkStore` の読み書きは**エラーチャネルを持たない**。したがって
`BlockReading` の 3 値と `BlockWriteOutcome` の 4 値は**すべてルールが決着させる**。
特に `ChunkNotLoaded` を air として扱わない。`Unchanged` をダーティ扱いしない。

### 根拠

`mc-worldgen/docs/public-api.md` §6-3（本リポジトリのミラー `domain/chunk-store-port.ts` に逐語）:

> `ChunkNotLoaded` を air と区別するのは必須である。ロード端の砂が「下は air」と教えられると、
> 未生成空間に落ちる。mc-meshing は逆に**意図的に混同する**（未ロード隣接は黒い壁ではなく
> 空として meshing されるべき）。描画には正しく、シミュレーションには誤りなので、
> 2 つの read は別リポジトリの別関数である。

> `Unchanged` がダーティにしないのは、同じブロックの置き直し（流体の水位再表明、
> レッドストーンの同値再計算）が正当な操作だからである。変更扱いにすると永久に毎 tick 再メッシュする。

全域である理由は本リポジトリ側の事情である。`StageRegistration.run` のエラーチャネルが `never` なので
（kernel 凍結チェックリスト問い 3、`domain/frame-contract.ts`）、
**ブロックを書くルールには失敗の置き場が無い**。エラーチャネルがあれば、握り潰す `catchAll` が生えるだけである。

### このバグの形

DN-GP-3 と同じ形をしている。クラッシュせず、型に違反せず、テストも落ちない。
`reading._tag === 'Block' ? reading.block : AIR` と 1 行書くだけで、
**ロード端の砂が世界から消える**。消えたことは誰も報告しない。

書き込み側にもう 1 つ穴がある。移動は「元を消す」「先に置く」の 2 回の書き込みで、
先の書き込みが拒否されうる以上、**素直に書くと元だけが消えてブロックが消滅する**。
`domain/entities/falling-block-move.ts` は元 → 先の順に書き、
先が拒否されたら元に**戻す**。逆順（先 → 元）にすると、失敗時の症状が「消滅」ではなく「複製」に変わる。
どちらも許容できないので、戻す分岐を書いてある。

### 構造的な防御

`BlockReading` / `BlockWriteOutcome` はタグ付きユニオンで、
判定は `switch` の**網羅**として書かれている（`fallingMaterial` / `canReceive` / `vacated`）。
mc-worldgen が 4 つ目の読み値を足せば、`tsc` がここで止まる。
`if (_tag === 'Block')` の 1 行では止まらない。

### 回帰テスト

`test/vertical-slice.test.ts`:

| it |
| --- |
| `` REGRESSION: `ChunkNotLoaded` is not air — sand does not fall out of the world `` |
| `` REGRESSION: a cell that reads `ChunkNotLoaded` does not receive a falling block `` |
| `REGRESSION: a refused destination write puts the block back rather than losing it` |
| `` REGRESSION: breaking air is `Unchanged` — no item, no dirty chunk, no falling-block work `` |
| `` REGRESSION: a break below the world is `OutOfWorld`, and the frame carries on `` |

後半 3 本は**変異テストで確かめてある**。`canReceive` の `ChunkNotLoaded` を `true` に、
戻す分岐を削除に、`NothingThere` を「仕事を積む」に書き換えると、それぞれ対応する 1 本だけが落ちる。

**2 本目と 3 本目の状況は、今日のチャンク形式では起こらない。** mc-worldgen のチャンクは柱なので、
あるセルと真下のセルは常に同じチャンクにあり、常に同じ residency を答える。
それでも固定してあるのは、**Port がその一致を約束していない**からである
（`getBlock` / `setBlock` は位置ごとに宣言されている）。
セクション化されたチャンク形式、メモリ圧による退避、並行アンロードのどれが来ても、
インターフェースは 1 行も変わらずにこの状況が到達可能になる。
そのため 2 本はストアの 1 メソッドだけを包んで書いてある（ダブルのロード集合では作れない）。

---

## DN-GP-12 設置は read-then-write。置ける / 置けないは kernel の能力に訊く

**規則**: `placeBlock` は**読んでから書く**。その窓は消せないので、消せないことを書き留める。
そして「そのセルは置き換えてよいか」は `isReplaceable`（kernel の `replaceable` 能力）に訊く。
自前のブロック名リストを書かない。

### 根拠

`<reference-impl>/packages/world/application/block-service-place-load.ts:48-58`:

```typescript
// Vanilla: placing into a fluid cell displaces the fluid (underwater building).
existing === 'AIR' || existing === 'WATER'
  ? Effect.void
  : Effect.fail(new BlockServiceError({ ... reason: `Block already exists at position ...` }))
```

**溶岩がこのリストから抜けている。** 手書きの 2 要素リストで、コメントは水中建築のことしか言っていない。
その結果、溶岩のセルへの設置は「すでにブロックがある」として拒否される。

これは `domain/chunk-store-port.ts` の `REPLACEABLE_IDS` から溶岩が抜けていた事故と**同じ 1 つの事故**である。
その行のコメントは帰結を 2 つ挙げていた ——
「落下する砂と砂利が溶岩を押しのけなかった、**そして設置が溶岩セルを occupied として扱った**」。
1 つ目はあの時点で直り、2 つ目はまだ書かれていないルールの話だった。これがその 2 つ目である。

### 読んでから書く窓は消せない

`domain/interactions/break-block.ts` は「読まない」ことを冒頭で強く主張している ——
`setBlock` が置き換えたブロックを返すので、先に読むのは TOCTOU であり費用の 2 倍払いでもある。

**設置ではその道が使えない。** 破壊は無条件に AIR を書くので、どのセルも合法な対象で、
何があっても書き込みは正しい。設置の対象は**置き換え可能でなければならず**、
`setBlock` が「何があったか」を教えてくれた時点で**それはもう上書きされている**。
`setBlock(cell, stone)` が土のセルに `Written { previous: dirt }` を返すとき、
「置いてよいか」の答えは土が消えた 1 命令あとに届く。戻すのは補償書き込みで、それ自体が失敗しうる。

だから読み、決め、書く。窓は実在し、次の 3 点をもって受け入れている:

- **参照実装も同じ形で同じ窓を持つ。** `ensurePlacementTargetIsAir` が読み、
  `commitPlacedBlocks` が書き、その間に `block-service-place-plan.ts` の読みが 4 回入る。移植である。
- **1 フレーム中、このリポジトリのストア書き込み手は 1 人だけ**である。
  `gameplay:interactions` と `gameplay:entities` は `after` で順序付いており、どちらも fork しない。
- **本当の修正は他リポジトリの API である。** compare-and-set —— `setBlockIf(position, expected, block)` ——
  が窓を完全に閉じ、それは mc-worldgen の `ChunkStore` の、`setBlock` の隣に属する。
  `domain/chunk-store-port.ts` はそのサービスを丸ごとミラーしているので、
  メソッドが生えた日にこのファイルは読みを 1 回と段落を 1 つ失う。

### 能力は 3 つとも別物である

kernel の audit §4.9 は「非固体」が 5 つの独立した概念であることを実測している。設置が触るのは 2 つで、
**雪がその 2 つを分ける行**である: 雪は**有効なスポーン面**であり（Mob は雪の上に立てる）、
**有効な取り付け先ではない**（松明は雪に刺さらない）。
`canSupportAttachments` と `validSpawnSurface` を 1 つの `solid` に畳むと、この行が消える。
参照実装は近い内容の負リストを 5 箇所に持っていて、audit はそれらが**互いに食い違っている**ことを数えた。

### 回帰テスト

`test/place-block.test.ts`:

| it |
| --- |
| `REGRESSION: lava is replaceable — a block may be placed into it` |
| `REGRESSION: refuses a block that would be placed inside the player` |
| `REGRESSION: snow supports a mob and not a torch — the two flags are not one flag` |
| `` REGRESSION: `ChunkNotLoaded` is not air — nothing is placed there `` |
| `REGRESSION: the stage passes the player’s position, so the body guard is live` |
| `REGRESSION: sand placed in mid-air falls — placement disturbs` |
| `a stone placement does not read the cell below at all` |

**変異テストで確かめてある。** `isReplaceable` を `!== AIR` に、`canSupportAttachments` を
`validSpawnSurface` に書き換えると、対応する 1 本がそれぞれ落ちる。
`domain/falling-block.ts:73-77` が挙げる「設置も `disturb` する側だ」も同様で、
**擾乱する位置を「書いたセル」に変えると 1 本だけ落ちる** ——
キューの項目 P は「P の**上**のブロックが P に落ちるか」を意味するので、
破壊は空けたセルを、設置は**置いたブロックの下のセル**を擾乱しなければならない。

---

## DN-GP-13 掘って出るものは kernel の表が決める。乱数の側だけがここ

**規則**: 掘って出るアイテムを `breakBlock` の戻り値から作らない。
kernel の `drops` / `harvestTool` 列に訊く。乱数が要る部分（fortune、ボーナスドロップ）**だけ**がここに書かれ、
その乱数は `domain/frame-rolls.ts` から**引数として**渡される。

### 根拠

kernel の `domain/block-harvest.ts` が境界を先に引いている:

> Kernel is pure and deterministic — `StageRegistration.run` has error channel `never`
> and no source of randomness — so it reports the base count and the fact that fortune
> applies, and lets the rule that owns the RNG do the multiplication.

capability-flag audit §6-9 は乱数ドロップ全般について同じことを言う（「`drops` では表現できない」）。
`domain/mob/mob-drop.ts` はこの段落の Mob 側の双子であり、本項はブロック側である。

### 直したのは 2 つで、目に見えるのは 1 つだけである

`stages/registration.ts` は `outcome.yielded` —— 書き込みが返した**バイトそのもの** —— を
送信箱に積んでいた。誤りは 2 つ同時に起きていた:

1. **石を掘ると石が出た。** ドロップ表が無いので「アイテム」＝「そこにあったブロック」だった。
   ダイヤ鉱石を掘れば鉱石ブロックが出る。docs/testing.md がこれを記録していた。
2. **素手で石が掘れた。** 道具のゲートも無いので、kernel の `harvestTool` 列**まるごと**が、
   それを読むはずの唯一のルールから到達不能だった。

**2 つ目のほうが危ない。** ゲートの無いドロップ表は、外から見ると完全に正しく見える ——
誰かが「ところでツルハシは何のために作るのか」と疑問に思うまでは。

### バイトと文字列の橋

`breakBlock` は `BlockId`（`Uint8Array` から出た**数**）を返し、
mc-sim の `InventoryService.add` は `ItemId`（**文字列**）を取る。
mc-compose の `docs/e2e-triage.md` §4.3 はこの不一致を「1 リポジトリからは立てられない」問いとして記録した。

kernel が答えを持っている: `blockTypeOfId` が数を名前にし、`itemOfBlock` が名前をアイテムにし、
`dropOfBlockId` が道具のゲートと合わせて 1 回で答える。`domain/block-vocabulary.ts` がそのミラーである。
**残っているのは呼び出しであって、変換ではない。**

### 回帰テスト

`test/block-loot.test.ts`:

| it |
| --- |
| `REGRESSION: stone yields COBBLESTONE, not the block that was there` |
| `REGRESSION: bare hands do not harvest stone` |
| `REGRESSION: an unknown byte has no name and no drop, rather than a default one` |
| `REGRESSION: the wrong tool FAMILY is slow, not fruitless` |
| `REGRESSION: fortune I is stochastic, not a rounded-down no-op` |
| `REGRESSION: silk touch suppresses fortune — they are mutually exclusive` |
| `REGRESSION: the bonus runs even though the block itself drops nothing` |
| `` REGRESSION: a NaN roll cannot produce a stack whose size is not a number `` |

`test/vertical-slice.test.ts`:

| it |
| --- |
| `a pickaxe turns a stone block into cobblestone in the outbox` |
| `the loot chain reaches an outbox and stops there — by name, not by number` |

**変異テストで確かめてある。** `resolveDrop` の tier 判定を外す、`blockLoot` に常に最良の道具を渡す、
ボーナス行を基本ドロップの有無でゲートする、fortune のシルクタッチ排他を外す —— の 4 通りで、
それぞれ対応するテストが落ちる。

---

## DN-GP-14 Absorption の残量とダメージ

Absorption の残量は状態効果の owner に保存し、軽減後のダメージを残量から先に差し引く。残量が 0 になっても効果は継続し、効果の失効時に残量を消す。

参照実装の `packages/entity/domain/status-effect.ts` はレベルごとに 4 HP を与え、`packages/entity/domain/player-health-resolution.ts` は吸収後の超過分を体力から引く。参照の `packages/entity/application/health-service.ts` は効果が切れたとき残量を 0 にする。

`test/absorption.test.ts` は残量とダメージが等しい場合、超過する場合、残量が 0 の場合、期限切れを確認する。`test/entities-stage-enchantment-coverage.test.ts` は防具と Resistance の軽減後に吸収することを確認する。

ダメージは防具 → Resistance → Absorption の順に軽減される。投射物には Resistance を適用し、火による投射物には Fire Resistance も適用する。`PlayerDamageEvent.damage.amount` は防具と Resistance による軽減後、Absorption による吸収前の値であり、全量を吸収した場合もイベントを出す。

**Breaking:** fire stage が `FireContact` ダメージをプレイヤーの体力へ直接適用するようになった。`FireContact` ダメージを体力から差し引いているホストは、二重適用になるため、その処理を止めなければならない。`vitalsOwnerId` が未指定の場合、`FireContact` ダメージを生む fire tick は commit されず、その tick の燃焼と延焼も進まない（以前は `vitalsOwnerId` が無くても fire は進んだ）。

survival-hunger runtime で starvation や `damage` のダメージに Absorption を適用するには、ホストが `makeGameplayFrameStateForOwner` に `statusEffectsOwnerId` を渡す必要がある。省略した場合は吸収されない。

保存状態の `absorptionHealthPoints` は有限数を受け付け、整数に限らない。Absorption 効果がない状態で正の残量を持つデータは拒否する。旧版はこの新しいキーを読めないため、保存後にダウングレードするとデータを読み込めない。

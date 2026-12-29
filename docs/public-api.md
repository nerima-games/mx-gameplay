# 公開 API

## 1. ホスト連携で中心となるのは stage 登録である

**ホスト連携の中心は stage 登録であり、ゲーム状態を問い合わせるサービスは公開しない。**

これは実装が未熟だからではなく、体験モジュールの定義そのものである。
**ルールはサービスではない。** 他リポジトリが `mx-gameplay` に尋ねたくなることを列挙すると、
「今インベントリに何が入っているか」「あの Mob はどこにいるか」「今何時か」— 全部**状態への問い合わせ**であり、
状態は `mc-sim` か `mc-worldgen` にある。`mx-gameplay` に聞くべきことは残らない。

`mc-compose` は `makeGameplayStages` を登録する。

```typescript
import { makeGameplayStages } from '@nerima-games/mx-gameplay'
```

stage が記録した異常は `GameplayFrameState.entityStageFaults` に保持し、`drainGameplayEntityStageFaults(state)` で `EntityStageFault` の配列として取り出す。
回収するホストは `makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId, statusEffectsOwnerId })` で作った state を保持し、同じ state と既存のサービス、commit を `gameplayStages(state, …, commit)` に渡す。`statusEffectsOwnerId` は任意で、渡すと survival-hunger の starvation と `damage` にも Absorption が効く。
標準の `makeGameplayStages` と `gameplayModule` は state を内部で生成し、その handle を公開しない。
`WorldDataFailure` は source、operation、座標、型付きの理由ごとに一度だけ記録し、drain 後も重複除去の履歴を保持する。
item-use の失敗は、対応する結果の型付き union からも参照できる。

`observeBlockState` は状態付き `BlockStateWorldPort` と座標を受け、作物の年齢または End 枠の eye を返す。対象外のブロックと不正な作物の状態も区別する。`observeEndPortalEyes` は指定した stronghold 中心の12枠を読み、すべて読み取れたときだけ eye の数を返す。枠の位置に枠ブロックが無い場合も eye なしとして数える。中心の指定は呼び出し側の責任である。未ロード、ワールド外、状態取得非対応、無効な座標は結果の `kind` で区別する。座標は各関数の入口で検証する。

`getGoalProgressView` は `GOAL_CATALOG` にある目標 ID を検証し、それ以外を `SchemaError` で拒否する。gameplay stage が記録した達成済みステージを返し、進捗は実行中に単調に増える。

`goalProgressSaveRegistration(state)` は目標進行を保存する slice を返す。ID は `goal-progress`、保存形式の版は 1 である。達成済み stage の ID を目標ごとに保持し、catalog にない目標や stage、重複、不正な構造を拒否する。復元が失敗した場合、進行は変わらない。slice がない旧データは、ホストが `{ version: 1, data: { goals: [] } }` を渡して復元する。

ホストは stage と同じ `GameplayFrameState` を保持し、他の保存状態と同じ frame 外のロック内で snapshot を呼ぶ。snapshot は進行の Ref を一度読む。ホストは保存 schema に結果を格納し、最初の frame と保存の開始前に検証・復元する。復元は進行全体を一度に置き換える。host の保存経路への接続は別途必要である。

goal.1 の `logs` は `oak_log`、`spruce_log`、`jungle_log`、`acacia_log` を数える。`planks` は `oak_planks` を数える。

`resolveBedSleep` の拒否理由は、別次元、昼（雷雨を除く）、距離、障害物、近くの敵の順に判定する。`withinReach` は目の位置からクリックしたブロックの AABB までの最短距離が `DEFAULT_BLOCK_REACH`（4.5）以内であることを示す。`obstructed` はクリックしたセルの真上が `passable` でないことを示す。もう半分のベッドは調べず、スラブや絨毯のように `passable` でないブロックも障害物として扱う。

`index.ts` はほかの要素も export する。`makeProjectileRuntime` は、mc-sim の `ProjectileServiceApi` を使う gameplay の呼び出し側に、`launch` と `step` だけを型付きで提供する。projectile の状態、物理計算、commit、event は mc-sim が所有する。この adapter は domain 間の連携向けに見える export で、ホスト連携の契約には含めない。ほかの export の分類は §5 に記す。

## 2. 契約（plan.md §4.1 逐語）

```typescript
interface StageRegistration {
  readonly id: StageId
  readonly after?: ReadonlyArray<StageId>   // 順序制約の宣言のみ。全順序は compose が解決
  readonly run: (dt: DeltaTimeSecs) => Effect.Effect<void, never, FrameServices>
}

interface GameModule<ROut, E, RIn, RRegister = never> {
  readonly layers: Layer.Layer<ROut, E, RIn>          // 提供するサービス群
  readonly frameStages: Effect.Effect<ReadonlyArray<StageRegistration>, never, RRegister>
}
```

この型は本来 `mc-kernel` の資産である。`domain/frame-contract.ts` はそれを**ローカルに再掲**したもので、
mc-kernel が publish された時点で削除される（[versioning.md](./versioning.md) §5）。
**そのため `index.ts` はこのファイルを re-export しない** — 所有していない型を公開 API に載せると、
約束済みの削除が消費者にとっての破壊的変更になる（§5）。
`interface` のまま写してあるのは仕様とコードを字面ごと一致させるためで、
`@typescript-eslint/consistent-type-definitions` の例外を `.oxlintrc.json` に明記してある。

`FrameServices` だけは kernel と意図的に食い違わせてあり、ここでは `never` である。
kernel の `ClockPort` を再掲すると**同じ文字列 ID を持つ別の `Context.Tag`** が 2 つできる。
それは「型が狭い」より遥かに悪い壊れ方なので、狭いほうを選んでいる。
`Effect<void, never, never>` は `Effect<void, never, ClockPort>` が要求される位置に代入できるため、
このファイルに対して書かれた stage は kernel import に差し替えても型検査を通り続ける。

### 2-1. `GameModule` を実装した（`gameplayModule`）

Layer は障害ではなかった。mx-gameplay はゲーム状態を所有するサービスを公開しない
（ルールはサービスではない。他リポジトリが本リポジトリに尋ねたくなることは実際には状態への問いであり、
状態は mc-sim か mc-worldgen にある。plan.md §2.3-1）。stage の fault は登録時に作る
`GameplayFrameState` に保持するため、`gameplayModule.layers` は `Layer.empty` である。

本当の障害は **`frameStages` が配列だったこと**である。本リポジトリの stage は Effect の中で確保した
`Ref` から組み立てられるので、`ReadonlyArray` 型のフィールドに入れる方法が無かった。
mc-sim が publish されても解決しない。縦切りスパイクが `frameStages` を Effect にしたことで解決した。

```typescript
export const makeGameplayStages: Effect.Effect<ReadonlyArray<StageRegistration>, never,
  ChunkStore | EntityManager | TimeService | WorldCommitCoordinator | DomainEventBus>

export const gameplayModule: GameModule<never, never, never,
  ChunkStore | EntityManager | TimeService | WorldCommitCoordinator | DomainEventBus> = {
  layers: Layer.empty,
  frameStages: makeGameplayStages,
}
```

### 2-2. `RRegister` は登録時の依存を表す。`RIn` は `never` である

`makeGameplayStages` は登録時に `ChunkStore`、`EntityManager`、`TimeService`、
`WorldCommitCoordinator`、`DomainEventBus` を取得する。
fault の記録と回収は同じ `GameplayFrameState` を使い、登録時の環境型に fault 用サービスを追加しない。

| | 値 | 意味 |
| --- | --- | --- |
| `RIn` | `never` | `Layer.empty` の構築に外部サービスは要らない |
| `RRegister` | `ChunkStore \| EntityManager \| TimeService \| WorldCommitCoordinator \| DomainEventBus \| GameplayBlockStateWorld` | 本リポジトリが stage を**登録**するのに要るもの |

**`run` の側は増えてはならない。** `StageRegistration.run` の文脈は kernel の `FrameServices` であり、
そこに `ChunkStore` を要求することは kernel に mc-worldgen のサービスを名指しさせることになる
（階層モデル、plan.md §2.2 が禁じている）。各依存は登録時に一度取得し、stage が共有する。

`ChunkStore`、`EntityManager`、`WorldCommitCoordinator`、`DomainEventBus` の語彙はそれぞれの所有元から使う。
`EntityStageFault` と `drainGameplayEntityStageFaults` は本パッケージの API である。
API lock は export と supporting declaration の両方を追跡する。

### 2-3. `simModule` に型引数を生やすべきか —— **生やすべきでない**

mc-sim は `EntityManagerLayer` を `simModule` に**入れずに**出荷し、判断をホストの配線段に預けた
（`mc-sim/docs/public-api.md` §7-5）。理由は正しい: `simModule` は `const` で、`S` はホストの選択であり、
既定値を出荷することは `BehaviourRepair` の無い `EntityManagerApi<unknown>` を出荷することになる。
そして「どのホストにとっても誤っている既定値は、既定値が無いより悪い」。

本リポジトリはそのホストの隣人であり、実際に配線した結果として**反対側の結論**に達した。
`simModule<S>()` にしても問題は解けず、隠れるだけである。

**1. 型引数がファントムになる。** これが決定的である。

```typescript
const EntityManagerLayer: <S>(initial?, repairBehaviour?) => Layer.Layer<EntityManager>
```

`S` は**戻り値の型のどこにも現れない**。コンテキスト同一性 `EntityManager` は引数を持たないからで、
それ自体は §7-1 の狙いどおりの性質である。しかしその結果、`simModule<S>()` の `S` も戻り値に現れず、
注釈を書かなかった呼び出し側では `unknown` に推論され、**型検査を通ったまま**
`EntityManagerApi<unknown>` のロスタが建つ。§7-5 が「既定値を出荷したときに起きる」と書いた欠陥が、
モジュール契約の形をして戻ってくる。今の形なら、誤った `S` は少なくとも
`EntityManagerLayer<Foo>()` と 1 か所に書き下されている。

**2. `simModule` の型は今のままでも変わらない。** `layers` の型は `Layer.Layer<...>` であり、
`EntityManagerLayer` を merge しても `EntityManager` が 1 つ増えるだけで `S` は入らない。
つまり型引数は**契約を何も強くしない**。破壊的変更（`const` → 関数）を払って得るものが無い。

**3. §4.3 が測ったのは「provide が 2 か所」ではなく「インスタンスが 2 つ」である。**
必要なのは `EntityManagerLayer` の呼び出しが合成ルートに 1 回しか無いことで、それは
`Layer.merge(simModule.layers, EntityManagerLayer<MobBehaviour>(...))` で同じように満たされる。

**では何が防御になるのか。** 型ではなく**名前**である。`S` を名指しできるのは
ルール層のリポジトリだけなので、mx-gameplay が唯一の名前を輸出する:

```typescript
import { gameplayModule, repairMobBehaviour, type MobBehaviour } from '@nerima-games/mx-gameplay'

const world = Layer.merge(
  simModule.layers,
  EntityManagerLayer<MobBehaviour>(undefined, repairMobBehaviour),
)
```

`MobBehaviour` は `HostileMobSnapshot | MobBehaviourRepairFault | CreeperFuse | PrimedTnt | EndermanFlinch | EcosystemMobState | DroppedItemBehaviour | undefined` の union である（`domain/entities/mob-frame.ts`）。mc-sim 側の変更なしに gameplay 固有の behaviour を加えられるのは、`EntityManager` の behaviour が型パラメータ `S` だからである。
`repairMobBehaviour` は mc-sim のロード経路が委譲してくる
`BehaviourRepair` で、mc-sim が「知らないと決めた型」を検査できる唯一の場所である。
**この 2 つを `index.ts` から export しているのは、他のすべての export とは違う理由による**
——「テストとプレビューが直接叩くから」ではなく、**ホストが名前で import しなければ正しく配線できないから**である。

残るハザードは正直に書いておく: ホストが `EntityManagerLayer<number>()` と書いても
**どちらのリポジトリのコンパイラも止められない**。`Context.GenericTag` を選んだ以上これは避けられず、
mc-sim の `EntityManager` 契約にも同じ制約がある。

**mx-gameplay 側で `simModule` の型引数が要らなかった証拠**は `RRegister` にある:
`ChunkStore | EntityManager | TimeService | WorldCommitCoordinator | DomainEventBus` に `S` は現れない。ホストがどう具体化しても、
本リポジトリが宣言する要求は 1 つのままである（テスト
`the roster requirement carries no behaviour parameter`）。

## 3. 標準 stage 順序と、このリポジトリが埋めるスロット

plan.md §4.2 の骨格:

```
input
  → simulation (physics → interactions → entities → fluids → redstone → time/weather)
  → camera-mirror
  → chunk-sync
  → render
  → post-fx
  → hud-sync
```

| スロット | 所有者 |
| --- | --- |
| `input` | `mc-render` |
| `physics` | `mc-sim` |
| **`interactions`** | **`mx-gameplay`**（`gameplay:interactions`） |
| **`entities`** | **`mx-gameplay`**（`gameplay:entities`） |
| **`fluids`** | **`mx-gameplay`**（`gameplay:fluids`） |
| `redstone` | `mx-redstone` |
| **`time/weather`** | **`mx-gameplay`**（`gameplay:time-weather`） |
| `camera-mirror` | `mc-sim` が正を所有し `mc-render` がミラー（plan.md §3.8） |
| `chunk-sync` | `mc-worldgen` / `mc-render` |
| `render` / `post-fx` | `mc-render` |
| `hud-sync` | `mx-ui` |

**`time/weather` の枠を埋めているのは stage であって、時刻の状態ではない。**
`gameplay:time-weather` はフレーム上の位置を確保しているだけで、時計を進めるのは
`mc-sim` の `TimeService.advance(dt)` である。この stage が育つのは「その時刻の**帰結**」——
天候遷移と、`domain/day-night.ts` の `hostileSpawnsAllowed` を使った敵対 Mob スポーンのゲート——であり、
どちらも mc-sim への書き込みとして適用される（§5 の `domain/day-night.ts` を参照）。

**この骨格そのものは誰も宣言しない。** `mc-compose` が所有する唯一の全順序であり（plan.md §2.3-3）、
この表は「compose がどう解決するはずか」の読み手向けの説明であって、コードのどこにも存在しない。
上の表を `mx-gameplay` の中に定数として書いた瞬間に §2.3-3 違反になる。

なお compose 側の骨格は具体的な id の列ではなく**フェーズ**の列である。
`gameplay:interactions` は「`interactions` フェーズ」に、名前空間ではなく**名前部分**で所属する。
つまり `mx-gameplay` が自分の stage を何と名付けるかは、フレーム上の位置に対して
「どんな仕事か」しか伝えていない——絶対位置は依然として compose だけが言う。

固定しているテストは 2 本ある。

- `` REGRESSION: this repository exposes no way to resolve a total order — only `after` constraints ``
  （`test/stage-registration.test.ts`）— 各 stage のキーが `['after', 'id', 'run']` ちょうどであることを assert する。
  `priority` や `index` を足そうとしたら、ここで止まる。
- `REGRESSION: exports nothing that would let a consumer resolve a total stage order`
  （`test/public-api.test.ts`）— `sortStages` / `stageOrder` / `totalOrder` / `framePipeline` / `runFrame` が
  バレルに現れないことを assert する。前者は registration の形を、後者は**モジュールの表面**を見ている。

## 4. 宣言している `after` が最小である理由

`mx-gameplay` が名指ししている他リポジトリの stage は**1 つだけ**である。

```typescript
export const UPSTREAM_STAGE_IDS = {
  simPhysics: StageId('sim:physics'),
} as const
```

残りの 3 本は自分の中のエッジ（`interactions → entities → fluids → time-weather`）だけを宣言する。

plan.md §4.2 を素直に読むと `input` の後ろでもあり、`redstone` の前でもある。しかし:

- **`input` は冗長。** `input` は `sim:physics` に先行するので、`sim:physics` の後ろにいれば自動的に `input` の後ろにいる。
  冗長なエッジは**全順序についての主張**であり、このリポジトリにはそれを言う資格がない。
- **`redstone` は書けない。** `after: [StageId('redstone:tick')]` は import を作らないので `pnpm check:deps` を通るが、
  `mx-gameplay` のフレーム位置を `mx-redstone` の存在に結びつける（[architecture.md](./architecture.md) §4-3）。
  plan.md §4.2 が `fluids → redstone → time/weather` と並べているのは事実だが、
  **その順序は `mc-compose` が言うことであって、こちらが言うことではない。**

原則: **自分の正しさが要求するものだけ宣言し、残りは compose に渡す。**
`sim:physics` を宣言している理由は自分の正しさに直結する — 移動中にブロックを狙うとき、
統合前の古い座標でレイキャストすると隣のセルを掘る。

なお `after` は「その stage が存在すること」への依存ではない。存在しない stage を名指しした場合は
エッジが無いものとして扱われるので、依存していない相手に対して順序を宣言することは契約上は可能である。
`mx-gameplay` にその必要がないだけである。

## 5. `index.ts` の全 export

**契約** = ホストが import してよいもの。**内部(可視)** = root export から参照できるが、ホスト連携の契約ではないもの。テスト、プレビュー、domain 間連携向けの export もここに含む。

`index.ts` から見える export の分類を下表に示す。内部(可視) も外から参照できる。
見えることと契約であることは別で、内部(可視) の変更は semver 上 minor 扱いになる（[versioning.md](./versioning.md) §6）。

> **`domain/frame-contract.ts` と `domain/position-key.ts` は re-export していない。**
> どちらも mc-kernel の仮置きであり、削除日が決まっている。バレルから `export *` すると
> `StageId` / `DeltaTimeSecs` / `StageRegistration` が**所有していないパッケージの公開 API** になり、
> 約束されている削除がすべての消費者にとって破壊的変更になってしまう。
> 消費者はこの語彙を kernel から取る。型は構造的に同一なので、kernel から import した消費者は
> 下表の署名に対してそのまま型検査を通る。mc-sim / mc-render / mc-playground-kit のバレルが
> 同じ判断をしており、mx-redstone / mx-ui も同じである。
> 固定しているテスト: `REGRESSION: does not republish mc-kernel’s vocabulary as its own`。

**この一覧は `test/public-api.test.ts` が名前ごと固定している。**
他のテストはすべてモジュールを直接 import しているので、`index.ts` から再エクスポートが 1 本落ちても
1 つも落ちない — それでいて唯一の消費者である `mc-compose` は壊れる。
ただしそのテストは「列挙されているものが全部契約だ」とは言っていない。
バレルを正直に保っているだけで、API を凍結してはいない。

### Autopilot

`decideAutopilot` は観測と直前の `AutopilotOutcome` から次の intent を選ぶ。外部 executor は `Select(location)` の成功時、実際に選択したホットバーの storage location を `Completed.selected` で返す。決定側はこの結果から選択状態を記憶する。ホットバー外の物は空きスロットへ移し、空きがなければ交換して選択する。

`GaveUp` の `NoVisibleLog`、`NoVisibleStone`、`NoVisibleOre`、`NoVisibleAnimal`、`NoVisibleFluid`、`NoVisibleGravel`、`NoVisibleMob`、`NoVisibleFortress`、`NoVisibleStronghold` は対象が観測範囲内で見つからないことを示す。`NoFuel`、`NoPlacementSpace`、`NoWalkableFloor` はそれぞれ燃料、設置場所、歩行先の床がないことを示す。`UnsupportedObjective` は未対応の目標や、食事後に消費が確認できない場合に使い、実行失敗は `ActionFailed` と元の outcome を返す。

`UseBlock { target }` は、手に持った物で対象のセルに働きかける右クリックを表す。headless の実行器は、対象がベッドなら `runtime.bed.sleep(target)` を呼び、選択中の物がバケツなら `requestBucketUse` で汲む・注ぐ操作を 1 tick 進めて結果を返す。バケツの届く範囲は目の位置から `DEFAULT_BLOCK_REACH` までで、外は `OutOfReach` になる。選択中の物が点火に使える品なら、届く範囲を確かめて `requestItemUse` を 1 tick 進め、成功を `Completed`、拒否を `Blocked` に写す。どちらにも当たらないとき、対象が空気・水・溶岩なら `MissingItems`、ほかのブロックなら `Unavailable` を返す。バケツが拒んだ結果は `Blocked`（`cause` に元の結果）、持ち物が満杯なら `NoRoom` に写す。`sleep` はベッドでないセルに `NotABed` を返す。判定は `resolveBedSleep` が行い、距離、障害物、別次元、昼、8 ブロック以内の敵を `SleepRejected` の理由として区別する。受理後は runtime の tick を 1 回ずつ進めて 2 秒（40 tick）待ち、待つあいだに敵が近づけば `Interrupted` を返して時刻を変えない。待ちを終えたときだけ時刻を夜明けへ進めて `SleepAccepted` を返す。実行器は `SleepAccepted` を `Completed` に、距離による拒否を `OutOfReach` に、それ以外を `Blocked`（`cause` に元の結果）に写す。

目標 4 の段階 `torch`、`shelter-or-bed`、`morning` は、石炭鉱石、羊 3 頭の羊毛、ベッドの経路で解く。`shelter-or-bed` はベッドを所持するか、置いたベッドが観測に見えたときに終わる。`morning` は、ベッドを置き、昼のあいだ待ち、夜に入ったら眠り、最初の夜を越えて昼になったときに終わる。就寝は時刻を当日の夜明け（`DAWN_FRACTION`）へ置き直すので、tick が戻る。眠らずに夜を越した場合は、tick が翌日の夜明けに達していれば終わる。夜の屋外では待たない。眠れないときは `ActionFailed` で止まる。壁と屋根で囲う経路はこの段階では作らない。

目標 5・6 の段階 `iron-ore`、`smelt-iron`、`iron-pickaxe`、`bucket`、`diamonds`、`diamond-pickaxe`、`obsidian` も `logs` から解く。鉄は石のつるはしで、ダイヤモンドは鉄のつるはしで、黒曜石はダイヤモンドのつるはしで掘る。精錬は 1 回の窯に raw_iron を必要な個数だけまとめて入れ、燃料は mc-sim の燃焼時間から全量を賄える個数を求める（燃焼時間ちょうどでは最後の 1 個が焼けない）。`obsidian` は水を汲み、溶岩の隣に注ぎ、`AutopilotMemory.pour` に注いだセルと tick を記憶して 20 tick 待ってから同じセルの水を汲み戻し、もう 20 tick 待ってプレイヤーが床に戻ってから黒曜石を掘る。同じ tick に注いで汲み戻すと水が引かないため待つ。水が見えない、または注いでから 600 tick たっても水が引かないときは `NoVisibleFluid` で止まる。終了時に手元に残るのは空のバケツではなく水の入ったバケツである。実行器の採掘は 400 tick で打ち切る。

`flint-and-steel` は鉄と砂利から火打石と打ち金を作る。`portal-frame` は壁を背に黒曜石の枠を組み、内側に入ってから点火する。`enter-nether` は門の内側で 20 tick ずつ待ち、次元がネザーになれば終わる。`nether-fortress` はネザーでネザーレンガを見つけると終わる。`defeat-blaze` と `blaze-rods` はブレイズへ近づいて戦い、それぞれロッド 1 本と 7 本で終わる。`blaze-powder` はロッドからパウダーを作り、`ender-pearls` はエンダーマンと戦ってパールを 13 個集める。

`ender-eyes` は目を 13 個以上持っていれば終わる。13 個未満でネザーにいるときは、ブレイズパウダーが無ければ群 c の `blaze-powder` へ戻り、そうでなければ見えている `nether_portal` のマスへ歩いて 20 tick 待ち、地上へ戻る。見えている門が無ければそのまま目をそろえる。真珠とブレイズパウダーがあれば `minecraft:eye-of-ender` のレシピで目を作り、どちらかが無ければ群 c の `ender-pearls`・`blaze-powder` へ戻る。`throw-eye` は目を 13 個未満しか持っていなければ `ender-eyes` へ戻り、飛んでいる目（kind `eye_of_ender`）が見えれば、そのときの足元から目への水平の向きを `AutopilotMemory.end.bearing` に、そのときの足元を `AutopilotMemory.end.origin` に記憶して `stronghold` へ進む。見えなければ目を選んで `UseItem` する。`throw-eye`・`stronghold`・`insert-eye`・`enter-end` は、ネザーにいれば `ender-eyes` へ戻る。目がそろっていて見える門が無ければ `NoVisibleMob` で止まる。`stronghold` は `end_portal_frame` か `end_portal_frame_filled` が見えると終わり、見えなければ記憶した向きの線に沿って 24 ブロック先へ歩く。投げた地点からの直線距離が 1152 ブロックに達したら止まる（`NoVisibleStronghold`）。`insert-eye` は `end_portal` が見えると終わり、見えている空のフレームのうち近いものへ目をはめる。空のフレームが見えなければ、見えているフレームを `END_PORTAL_FRAME_OFFSETS` の分だけずらした中心の候補から、見えているフレームが多いもの・向きの線に近いもの・プレイヤーが輪の外にいるものの順で優先して 1 つ選び、その中心から半径 4 ブロックの円を 45 度ずつ回る位置へ歩く。見えているフレームが無ければ `stronghold` へ戻る。`enter-end` は次元が `end` になると終わり、見えている `end_portal` へ `UseBlock` する。`AutopilotMemory.end` は `bearing`・`origin`・`dragonDefeated` を持ち、投げた向きと投げた地点、竜を倒した印を実行の間持ち越す。`dragonDefeated` は d2 の `defeat-dragon` が立てる。bot の観測の `entities` には、`runtime.end.snapshot` が返す飛んでいる目と竜も入る。

`AutopilotObservation.distant` は任意の遠景で、`blocks` は目から扇状に出した 2,304 本の視線が 40 ブロック以内で最初に当たったブロック（通り抜けた水面を含む）、`entities` は 40 ブロック以内で視線が通る entity である。遠景の視線は水と当たり判定の無いブロックを通る。`blocks` と `entities`（5 ブロック以内）の意味は変わらず、群の判断は遠景を読まない。遠景は行き先を選ぶためだけに使う。

`AutopilotMemory.exploration` を持つ記憶を探索の層に渡すと、対象が見えないときは探し（地上は 16 ブロック四方の区画を開始点から 256 ブロックまで、石と鉱石は階段掘りで y=8 まで）、失敗した操作は判断前の記憶に戻してやり直す。同じ対象で 3 回失敗するとその対象を 600 tick 候補から外す。区画が尽きる、6,000 tick の間に持ち物・行った区画・掘った深さが変わらない、tick を進めない判断が 20 回続く、のいずれかで `GaveUp` の `SearchExhausted` になる。`exploration` の無い記憶の判断は `decideAutopilot` と同じである。探索の層は package の入口からは公開していない。

headless 実行器は、選んだ物が `eye_of_ender` なら `runtime.end.throwEye` を呼んで 1 tick 進め、`UseBlock` の対象が `end_portal_frame` なら `runtime.end.insertEye`、`end_portal` なら `runtime.end.usePortal` を呼ぶ。

`defeat-dragon` は End で帰りの `end_portal` が見えると撃破を記憶して終わる。竜が見えれば強い武器を選んで攻撃し、見えなければ足場の中央で待つ。headless 実行器は竜への `Attack` の照準 tick 中に竜が perching を離れて `OutOfReach` になったときだけ、空振りとして 20 tick 待って `Completed` を返し、他の失敗は `Failed` のまま返す。竜の段階の終了は呼び出し側が `until` で渡す停止条件に依存する。`return-portal` は撃破の記憶がある状態で地上へ戻ると終わる。記憶が無ければ `defeat-dragon` に戻り、End の帰りの門を使う。

headless の `Place` は対象に接する支えを下、左右、前後、上の順に試す。どの面にも照準できなければ `OutOfReach` を返す。

`makeHeadlessRuntime` の第 4 引数に `{ worldSeed }` を渡すと、`runtime.end` でエンダーアイの投擲とフレームへの装着を行える。種を省略すると両操作は `Unavailable` を返す。`selected` は選択した `StorageLocation` で、各操作は `{ kind: 'Completed' }` または `{ kind: 'Failed', reason }` を返す。`usePortal` は End への移動と帰還を行う。End では `END_ARRIVAL_ORIGIN`（y=76、島の地面より上）に足場を作り、地上では `OVERWORLD_RETURN_POSITION` の x・z の列で最も高い固体または流体の上へ戻す。`attackDragon` は距離と視線を判定する。`HeadlessEndPort` の結果型 `HeadlessEndResult` の失敗理由 `HeadlessEndFailureReason` は `Unavailable`、`MissingItems`、`OutOfReach`、`Blocked` である。`HeadlessEndSnapshot` は飛行中の目の ID と位置、および End にいる生存中の竜の ID と位置を返す。`tick` は目の飛行と竜の事象を進める。

headless runtime の `tick` はネザーの門を通過した後、到着先の門を作るか既知の門を再利用する。到着処理が失敗すると `HeadlessPortalArrivalFailure` を返す。この失敗には通過元と到着先を含む `travel` と失敗の `cause` が入る。失敗後の runtime は保存や再試行に使わず、破棄する。

到着処理より前にプレイヤーは移動済みである。ブロックの commit が成功した後でプレイヤーの復元が失敗すると、到着先のブロックと門の候補は残り、プレイヤーは最終着地位置への復元前の状態にある。門の候補は runtime の存続中だけ保持され、再生成後の復元は保証しない。溶岩を含む危険な場所への着地は除外しない。

近接攻撃の inventory location は 0〜8 と mc-sim の `HOTBAR_START` から `HOTBAR_START + HOTBAR_SIZE - 1`（27〜35）を受け付ける。その他の位置は拒否する。

### domain/entities/projectile-runtime.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `ProjectileRuntime` / `makeProjectileRuntime` | 内部(可視) | `mc-sim` の `ProjectileServiceApi` から `launch` と `step` を委譲する。projectile の識別子、物理、commit、event は mc-sim が所有する |

### domain/interactions/draw-bow.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `bowDrawView` | **契約** | ホストが `FixedDurationSecs` の引き時間または未使用を渡し、引き具合と発射可能かを取得する |
| `BowDrawFraction` / `BowDrawFractionSchema` | **契約** | 弓の引き具合を 0 以上 1 以下で表す型と schema |

### domain/interactions/mining-progress.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `miningView` | **契約** | 採掘進捗と選択 item から必要な道具、採取可能か、残り秒を導く |

### domain/mob/hostile-combat.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `SHIELD_DISABLE_TICKS` | 内部(可視) | 盾の無効化期間、100 tick |
| `prepareHostileAttackWithShieldCooldown` | 内部(可視) | 盾の無効化を考慮して敵の攻撃結果と期限を計算する |

### stages/registration.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `makeGameplayStages` | **契約** | stage 登録時に `ChunkStore`、`EntityManager`、`TimeService`、`WorldCommitCoordinator`、`DomainEventBus`、`GameplayBlockStateWorld` を要求する（§2-2） |
| `gameplayModule` | **契約** | `makeGameplayStages` を包む `GameModule`。`layers` は `Layer.empty` |
| `GameplayBlockStateWorld` / `GameplayBlockStateWorldApi` | **契約** | `stages/gameplay-block-state-world.ts` から `index.ts` が直接 export する、ホストが提供する 6 本目の登録サービス。`forDimension(dimension, ownerChanges?, expectedWorldRevision?)` はその次元に束ねた `BlockStateWorldPort` を返す。port の read は現在のブロック状態を返し、write は状態付きの `BlockEdit` を C7 の `WorldWritePort` へ送る。`ownerChanges` があれば同じトランザクションで commit し、`expectedWorldRevision` はそのトランザクションが検査する。dimension revision はホストの adapter が自分の world coordinator から取得して C7 batch を組む |
| `EntityStageFault` / `drainGameplayEntityStageFaults` | **契約** | `GameplayFrameState.entityStageFaults` に記録した fault を回収する。`WorldDataFailure` は source、operation、位置、型付きの理由で重複を除き、drain 後も同じ記録を繰り返さない |
| `GameplayStageWorldFaultReason` / `GameplayStageBlockTypeDecodeFailure` / `GameplayStageMissingBlockReadFailure` / `GameplayStageUnavailableBlockReadFailure` | **契約** | world fault の理由の pure 型。`BlockStateCodecFailure`、`LightQueueUnderflowError`、`UnregisteredBlockId`、`MissingBlockReadResult`、`ChunkNotLoaded`、`OutOfWorld` の情報を保持する |
| `GameplayStageItemUseWorldFailure` | **契約** | `WorldDataFailed` のみ。理由は `GameplayStageBlockTypeDecodeFailure` または `GameplayStageMissingBlockReadFailure` |
| `gameplayStages(state, store, entities, inventory, player, time, …, commit, blockStateWorld)` | **契約（state handle の保持用途）** | ホストが保持する state と既存サービス、commit から stage を構築する。末尾の `blockStateWorld` を省くと、状態を要するドア・階段の配置は `StateRuleUnavailable`、ブロック状態規則は `PortUnavailable` になる。fault を回収するホストは同じ state を drain に渡す。プレイヤー位置と時刻はそれぞれ PlayerService と TimeService が権威であり、互換Refはステージから読まない |
| `makeGameplayFrameStateForOwner` | **契約（state handle の生成用途）** | `{ coordinator, vitalsOwnerId, statusEffectsOwnerId? }` から state を作る。`statusEffectsOwnerId` を渡すと survival-hunger の starvation と `damage` にも Absorption を適用し、省略すると吸収しない。ホストはこの handle を stage 構築と fault 回収に保持する |
| `makeGameplayFrameState` | 内部(可視) | 再入可能な初期化。テストが 2 つ作って独立性を検査する（DN-GP-6） |
| `GameplayFrameState` | **契約（handle 型のみ）** | stage 構築と fault 回収に渡す handle。内部は一時状態でありセーブ対象ではない。文書化された受信箱以外の内部Refへの直接書き込みは契約に含めない |
| `HeldInventorySlotIndex` / `HeldInventorySlotIndexSchema` | **契約** | 手に持つ stack の player storage index。0〜8 または 27〜35 を受け付け、配置はホストが決める。Drop・PickBlock の `HotbarInventoryContext` も同じ slot を受け付ける |
| `setUseHeld` / `getSpyglassUse` | **契約** | ホストは `selectedHotbarSlot` に `HeldInventorySlotIndex` または `undefined` を毎 frame 設定し、`setUseHeld` で使用ボタンの押下・解放を積む。選択 item は動物の誘導と修繕の対象にも使う。`undefined` の間、修繕はメインハンドを対象にしない。`getSpyglassUse` は望遠鏡の使用状態を返す。`offhand` が盾なら押下で構え、解放と死亡で下ろす。盾が無効化されたあとは押し直すまで構えない。手に望遠鏡を持つ間の押下は望遠鏡だけが使い、盾は構えない |
| `getHeldToolView` | **契約** | ホストが `heldSlotIndex` を含む同一 tick の snapshot と地図・初期地点の取得手段を port に渡し、選択中の道具の表示状態を取得する |
| `getMiningView` | **契約** | 採掘進捗と同一 tick の選択 item から必要な道具、採取可能か、残り秒を取得する。採掘中でなければ `null`、破壊不能なら残り秒は `null` |
| `getAnimalsView` | **契約** | 同じ revision のプレイヤーと動物を読み、同じ次元の指定半径内にいる生存中の牛・豚・羊・鶏・ハチの種類、年齢、恋と繁殖待ちの残り tick を返す。羊には毛刈り状態も返す。半径は非負の有限値として検証する。旧データの動物状態が無い場合は成体で残り tick は 0 とする |
| `requestAnimalItemUse` | **契約** | 指定した対象への給餌、毛刈り、搾乳を要求し、結果を `drainItemUseResults` で取得する。搾乳（`MilkAnimal`）は大人の牛だけが対象で、`slotIndex` の `bucket` を 1 個減らし、`milk_bucket` を 1 個入れる。クリエイティブでも同じ。入る枠が無ければ `InventoryFull` を返し、何も変えない。実行時に 3 ブロックを超える対象と別次元の対象は `InvalidTarget` で拒否する。手持ちの `slotIndex` は `HeldInventorySlotIndex` で、捨てる操作と pick block も同じ。pick block はその番号が 0〜8 なら hotbar を 0〜8、27〜35 なら 27〜35 とみなす |
| `isAnimalFood` | **契約** | 手持ちの品がその動物の餌かを返す。右クリックを餌と他の使用に振り分けるために使う |
| `requestTargetedAnimalItemUse` | **契約** | 照準の最初のエンティティに対して給餌、毛刈り、搾乳を要求する。対象が動物でなければ拒否される。ブロックが手前にある場合や対象が無い場合は要求しない。結果は `drainItemUseResults` で取得する |
| `getFishingView` | **契約** | coordinator の釣り owner から actor の浮き ID と `cast` / `bite` を読む。釣りをしていなければ `null`。owner の読取失敗は Effect のエラーとして返す |
| `getRidingView` | **契約** | 車両 service から乗員の車両を読む。乗っていなければ `null` |
| `getShieldView` | **契約** | 構えと防御の有効状態、無効化の残り tick を読む。無効化は保存されず、読み込み直すと消える。`HostileMobSnapshot.heldItem` が斧の mob の近接攻撃を盾で防ぐと、盾は 100 tick 無効になる |
| `requestUseEmptyMap` / `MapItemUseResult` | **契約** | `HeldInventorySlotIndex` で空地図の使用を要求し、`drainItemUseResults` で結果を取得する。消費と地図台帳の追加は同じ commit で確定する |
| `GAMEPLAY_MAPS_OWNER_ID` | **契約** | 地図台帳を登録し、stage の `mapsOwnerId` に渡す owner ID |
| `requestShieldBlocking` | 内部(可視) | `SetShieldBlocking` を次の entities tick に積む。盾の装備状態と構え時間は stage が検証する |
| `setPortalCandidates` | **契約** | ホストが宛先次元ごとの既知ポータル snapshot を渡す。未設定の次元は空候補として扱い、新規ポータル設計になる |
| `settleNetherPortals` / `PortalSettlementFailure` | **契約** | ホストが自分でブロックを壊した commit の後に、壊した位置を `origins` として渡す。枠が欠けた門のブロックを全部消し、消えた位置を `candidates` から外す。`candidates` には `GameplayFrameState.portalCandidates` を渡す。stage が処理する採掘と爆発では呼ばない。失敗しても元の commit は残り、門のブロックは 1 つも消えない |
| `drainPortalTravels` | **契約** | 成立した移動を FIFO で 1 回だけ取り出す。2 回目の drain は空になる |
| `PortalTravelEvent` | **契約** | 出発次元・出発セル・`PortalTravelPlan` を束ねる。`portalToCreate` が `Some` のときだけホストが世界生成を行う |
| `requestMeleeAttack` / `MeleeAttackRequest` | 内部(可視) | 近接 1 回分を次の interactions stage に積む。任意の `motion`（`onGround`・`fallDistance`・`onClimbable`・`inWater`・`sprinting`・`passenger`）にホストが持つ攻撃者の運動状態を渡すと、stage がバニラの `Player#attack`（Java Edition 1.21.1 と 26.3）と同じ条件で 1.5 倍のクリティカルを適用する。条件は `fallDistance` が 0 より大きく、地上・はしごなどの登れるブロック・水中・盲目・騎乗・スプリントのいずれでもなく、攻撃チャージが `MIN_ATTACK_COOLDOWN_FOR_CRITICAL` 以上で、標的が生物であることである。盲目は stage が状態効果から導く。車両の乗員 ID はプレイヤーと結び付かないため、騎乗は `passenger` でホストが渡す。`fallDistance` は `MeleeFallDistanceSchema`（非負の有限値）で作る。`motion` を省くとクリティカルにならない。値が不正（負や非有限の `fallDistance`、真偽値でないフラグ、欠けたキー、余分なキー）の要求は、`InvalidMeleeTargetInput`（`field: 'motion'`）を stage 失敗として記録し、ダメージを与えずに失敗結果を返す。エンダードラゴンはバニラで部位に当たるため、クリティカルにならない |
| `requestTargetedPrimaryAttack` | 内部(可視) | プレイヤーの姿勢から敵とブロックを同じクリックで解決し、敵がブロックより手前なら `pendingMeleeAttacks`、それ以外でブロックがあれば `pendingBreaks` の片方だけに積む |
| `TargetedPrimaryAttackResult` / `TargetedPrimaryAttackOptions` | 内部(可視) | 結果は `Melee`（`ShotHit`）/ `Block`（`BlockTarget`）/ `None`。既定値は melee reach 3、damage 1、block reach 4.5。`meleeMotion` は melee 要求の `motion` としてそのまま渡る |
| `requestBlockMining` / `BlockMiningAttempt` / `getMiningProgressFraction` | **契約** | block を掘り続ける間、ホストは各 simulation frame で位置・次元・選択スロットを送る。呼び出しが無い frame で進捗は解除される。stage はスロットのツールと Efficiency、頭部装備の Aqua Affinity、目の位置の水中判定、状態効果の採掘倍率を読み、バニラの 1/20 秒 tick 境界で破壊する。progress fraction は HUD に使える |
| `PlacementRequest` / `ItemUseRequest` | 内部(可視) | 受信箱に積む要求の形。`ItemUseRequest` は従来の tagless な点火要求を維持しつつ、耕作・植付け・収穫・食事・炉進行・バケツ使用・釣りを `action` で判別する additive union。相関付き配置結果は `WorldDataFailed` を、farming item-use 結果は `GameplayStageItemUseWorldFailure` を返す。旧 `requestBlockPlacement` は相関結果を作らず、fault を同じ `entityStageFaults` に記録する。`PlacementRequest.targeting.hitY` は `StairHitHeight`（[0, 1]）で、照準 helper は命中点のワールド Y の小数部から作る。`targeting.verticalLook` は視線が上下に 45 度を超えるときだけ付く。`piston`、`sticky_piston`、`repeater`、`comparator`、`observer`、`dispenser`、`dropper`、`hopper` と、側面をクリックした `redstone_torch`（`redstone_wall_torch` になる）の配置は `targeting` と block 状態の port を要し、欠けると `StateRuleTargetingUnavailable` か `StateRuleUnavailable` で拒む。`furnace`、`chest`、`ender_chest` は `targeting` があれば正面を置いた人へ向け、無ければ既定の向きで置く。チェストの `type` は常に `single` で、隣のチェストとは結合しない。`kelp` と `seagrass` は水源のマスにだけ置け、流水や陸では `NotInWaterSource` で拒む |
| `requestSoilTill` / `requestCropPlanting` / `requestPotatoPlanting` / `requestPotatoHarvest` / `requestFurnaceAdvance` / `requestBucketUse` / `requestFishingCast` / `requestFishingAdvance` / `requestFishingCancel` / `requestFishingReel` / `drainItemUseResults` | **契約** | 相関 ID 付きの item use enqueue/drain。炉は host 所有の snapshot を最大 10 秒だけ決定的に進め、未処理時間と typed plan を返す。バケツは host が出発・対象次元を明示し、gameplay が world cell と `InventoryService` の交換を原子的に確定して流体フロンティアを起こす。釣りは gameplay が進行中の cast だけを保持し、結果に更新済みロッドと釣果を返す。cast 時の Lure・Luck of the Sea と open water の判定は `GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID` の owner に cast と同じ commit で記録し、reel や cancel の commit で消す。記録の無い進行中 cast は、要求の `toolLocation` にあるロッドと浮きの周囲 5x4x5 のブロックから復元する。復元できない要求は stage fault を記録して処理しない。Advance 要求は `toolLocation` を持たないので、記録の無い cast では毎回 `FishingRodNotHeld` の fault になる。host はその cast を `toolLocation` 付きの Reel か Cancel で終える。host はその結果を inventory へ原子的に反映する。耕作と植付けは gameplay が world write を行う。`requestCropPlanting` は手持ちの種を引数に取り、結果は `PlantCrop` で返る。食事で器が残る食べ物は、同じ commit で器を inventory へ返し、入らない分は足元へ落とす。収穫の成熟状態と乱数、食事前の vitals は host が渡し、結果に従う inventory・vitals・炉状態の反映も host が所有する |
| headless の炉状態 | **契約** | runtime が次元と位置別の炉状態を保持し、runtime の再生成時には保存されない |
| `requestEnchantmentTableOffers` / `requestEnchantmentTableApply` / `drainEnchantmentTableResults` と各 request/result `Schema` | **契約** | 相関 ID 付きで offers を要求し、選択した offer の適用結果を受け取る。要求には台の位置を含み、本棚数は含まない。mx-gameplay は stage request と offer session を管理し、mc-sim の `EnchantmentTableService` が台の周囲のブロックから本棚数を数えて offers を生成し、選択した offer を inventory・vitals へ原子的に適用する。結果の `OffersGenerated` は数えた本棚数（0〜15）を `bookshelfCount` に持つ。offers 要求時または適用時に要求位置のブロックがエンチャントテーブルでなければ、結果は `table-missing` の `Rejected` になる。本棚数の計数に使う周囲の位置が chunk 未ロードかワールド外で読めなければ、offers を生成せず `table-area-unloaded` の `Rejected` を返し、読めなかった位置を `EnchantmentTable` source の `WorldDataFailure` として記録する |
| `GameplayTargetingSnapshotContext` / `requestTargetedBlockBreak` / `requestTargetedBlockPlacement` / `requestTargetedBlockUse` / `resolveTargetedBlock` / `requestTargetedItemUse` / `requestTargetedSoilTill` / `requestTargetedCropPlanting` / `requestTargetedPotatoPlanting` | **契約** | context には `WorldCommitCoordinatorApi`、`playerOwnerId`、`entitiesOwnerId` を指定する。各 helper は World Commit Coordinator (WCC) から同じ revision の player/entity snapshot を読み、照準を解決する。revision が 3 回の取得試行で揃わない場合は `WorldRevisionConflict` を型付きで返し、入力を enqueue しない。block use はレバーと作業台を優先し、ドア、repeater、comparator はブロック状態規則の受信箱へ回し、それ以外は通常の配置へフォールバックする。`requestTargetedCropPlanting` は context に `cropOwnerId` も指定し、手持ちの品目をそこへ植えられないとき（作物の記録が残るマスを含む） `Option.none` を返して enqueue しないので、host は同じ入力を食事などへ回せる。届く距離を省くと survival の `DEFAULT_BLOCK_REACH`（4.5）になる。creative の host は `CREATIVE_BLOCK_REACH`（5）を渡す |
| `requestBlockUse` / `drainBlockUseResults` | **契約** | `requestId` で相関したレバー操作と作業台を開く操作の結果の enqueue/drain。結果は 1 回だけ drain される |
| `BlockUseRequestId` / `BlockUseRequest` / `BlockUseResult` | **契約** | 成否を入力イベントへ返す相関付きプロトコル。結果は 1 回だけ drain される |
| `BlockStateRuleRequest` / `BlockStateRuleResult` / `requestBlockStateRule` / `drainBlockStateRuleResults` | **契約** | ドア・階段・redstone 部品の配置、repeater の遅延、comparator のモード、作物・苗木・骨粉のブロック状態規則を相関 ID 付きで enqueue/drain する。`gameplay:block-state-rules` stage が `GameplayBlockStateWorld` の port で状態を読み書きし、port が無い構成では結果が `PortUnavailable` になる。階段の配置はクリックした面と側面上の命中高さを使う。小麦とジャガイモは速度レベルから成長確率を求め、ネザーウォートは random tick ごとに固定 10% で成長する。要求の乱数・速度レベル・骨粉の段数・命中高さは brand 型で、ホストは下の `domain/interactions/block-state-rules.ts` の Schema で decode して作る。範囲外の値は要求を作る時点で弾かれるので、結果の `InvalidInput` は速度レベルの欠落（`cropSpeedLevel`）と最大値を超える作物 age（`cropAge`）だけである。苗木は幹 4〜6 段のオークになり、幹が塞がっていれば `NoChange` の `blocked` を返す。草ブロックへの骨粉は周囲に草と花を生やす |
| `requestBoneMeal` | **契約** | 相関 ID 付きの骨粉 use を enqueue する。小麦とジャガイモの作物の記録を `advanceCropByBoneMeal` で進め、骨粉 1 個の消費と同じ commit にする。記録が無ければ `cropOwnerMismatch`、成熟していれば `mature` を返し、どちらも消費しない。苗木と草ブロックにも使え、何も変わらなければ `noGrowth` を返して消費しない |
| `LAVA_TICK_INTERVAL` | 内部(可視) | 暫定値。プレビューで測って決める |

### stages/gameplay-owner-registrations.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `GAMEPLAY_*_OWNER_ID` / owner snapshot schemas / `gameplayOwnerRegistrations` / `GAMEPLAY_OWNER_REGISTRATIONS` | 内部(可視) | gameplay の entity owner IDs、snapshot schemas、registration builder と一覧を定義する |

下表は**全部ではなく、判定の型が違う Ref**を挙げている —— 残りは同じ型
（受信箱 / 送信箱）のどれかで、`stages/registration.ts` の冒頭が 1 本ずつ論じている。

| `Ref` | 何のためか | 判定（セーブファイルに要るか） |
| --- | --- | --- |
| `fallingBlocks` | 落下ブロックのキュー | 要らない。1 フレームで再構成される |
| `fluidFrontier` | 流体のフロンティア | 同上 |
| `tickCount` | 溶岩の tick を刻む | 同上 |
| `pendingBreaks` | **受信箱**。今フレームの破壊要求 | 要らない。セーブが記録するのは「ブロックが無い」ことであって「ボタンが押されていた」ことではない |
| `pendingBlockMiningAttempt` / `miningProgress` | **受信箱 / 作業中 progress**。ホストが毎 frame 提出する対象と、1/20 秒単位の破壊進捗 | 要らない。ボタン入力と途中 progress はセーブせず、対象が変わるか入力が途切れると破棄する |
| `pendingItemUses` / `itemUseResults` | **受信箱 / 送信箱**。今フレームの点火・耕作・ジャガイモ・炉進行要求と相関結果 | 要らない。`pendingBreaks` と同じ理由。作物の経過時間と炉状態は mc-sim / host が所有し、gameplay は判定済み入力から plan だけを返す |
| `fishingSession` | 進行中の釣り cast | 要らない。ロッドと釣果の inventory 反映は host が所有し、ここには次フレームまでの純粋な相互作用状態だけを置く |
| `usedItems` | **送信箱**。点火に使われた道具。`consumedItems` と**別**なのは、`InventoryService` の動詞が違う（消費ではなく耐久の消耗）からである | 要らない。同上 |
| `pendingBlockUses` / `blockUseResults` | 相関 ID 付きのレバー use 受信箱 / 結果送信箱 | 要らない。レバーの on/off はホストのワールド状態であり、ここには保存しない |
| `pendingBlockStateRules` / `blockStateRuleResults` | 相関 ID 付きのブロック状態規則の受信箱 / 結果送信箱 | 要らない。フレーム間の受け渡しであり、ブロック状態はホストが保存するワールドにある |
| `portalCandidates` / `portalTravels` | 宛先次元別の既知ポータル snapshot / 成立した移動の送信箱 | 要らない。ポータル台帳と生成済み世界はホストが保存し、ここにはフレーム間の受け渡しだけを置く |

受信箱は mc-render の入力イベントになる。**送信箱のうち採掘のぶんは消えた** ——
`domain/inventory-port.ts` が mc-sim の `InventoryService` を丸ごと写し、
`gameplay:interactions` が採掘したスタックごとに `add` をちょうど 1 回呼ぶ。
`add` が返す「入らなかった数」が 0 より大きければ、stage は破壊前に保持したセル座標へ
`spawnDroppedItems` で dropped-item entity を作る。全量を再度渡さず **leftover だけ**を spawn するので、
部分受理でも二重入庫にならない。拾得は後続フレームの `gameplay:entities` が行い、全量が入れば despawn、
まだ入らない分があれば同じ entity の count を縮める。
`consumedItems` / `usedItems` は送信箱のままで、理由はそれぞれ
「`remove` は書き込みの**後**では遅い」と「mc-sim の公開 api に `damageSlot` が無い」である。
**送信箱は所有ではない**（何も問い合わせられず、drain されるだけ）ことが、
「1 つの名詞に 2 人の所有者」（DN-GP-7）にならない理由である。
固定しているテスト: `REGRESSION: the frame state holds no time of day and no day length`
（キーの集合をちょうどで検査するので、6 本目は diff で議論になる）、
`REGRESSION: every Ref in the frame state is frame-local scratch, not saved state`。

> **時刻に関する export はここに 1 つも無い。**
> `timeOfDaySecs` / `dayLengthSecs` の `Ref`、`DEFAULT_DAY_LENGTH_SECS`、`advanceTimeOfDay` は
> 削除された。時刻はセーブファイルに要る = **名詞**であり（plan.md §2.3-1）、
> `mc-sim/domain/time-of-day.ts` が `mc-sim/application/time-service.ts` の背後で所有する。
> ここにあった `DEFAULT_DAY_LENGTH_SECS` は 1200 で、mc-sim の 400 と**食い違っていた** —
> 1 つの名詞に 2 人の所有者がいて、セーブされるのは mc-sim の側だけである。
> 固定しているテスト: `REGRESSION: exports no day-length default and no way to advance the clock`
> （`test/public-api.test.ts`）、`REGRESSION: the frame state holds no time of day and no day length`
> （`test/stage-registration.test.ts`）。
> **残ったのはルールのほうである** → `domain/day-night.ts`（下記）。

### domain/day-night.ts（**時刻に対する「ルール」。状態は持たない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `isNight` | 内部(可視) | `Result.Result<boolean, DayNightInputFailure>`。正規化した時刻が 0.75 より大きいか 0.25 より小さければ成功値は true。mc-sim の夜判定と同じ区間 |
| `dayPhase` | 内部(可視) | `Result.Result<DayPhase, DayNightInputFailure>`。成功値は `'night'` / `'dawn'` / `'day'` / `'dusk'` で、`isNight` と矛盾しない |
| `hostileSpawnsAllowed` | 内部(可視) | `isNight` の名前付き別名で、同じ `Result` 型を返す。敵対 Mob スポーンの粗いゲート |
| `DAWN_FRACTION` / `NOON_FRACTION` / `DUSK_FRACTION` | 内部(可視) | 0.25 / 0.5 / 0.75 |
| `TWILIGHT_BAND` | 内部(可視) | 0.05。**演出上の区別であり、スポーン判定には使わない** |
| `DayPhase` | 内部(可視) | 型 |

これらの関数は時刻の数値を受け取り、有限値を 1 日の位相へ正規化する。非有限値は `DayNightInputFailure` を返す。
`Ref` も、既定の日長も、順序制約も持たない。だから `mc-sim` と同期する必要がない。
`timeOfDay` は mc-sim が所有する 1 日の分数であり、[mc-sim の public-api.md](https://github.com/nerima-games/mc-sim/blob/main/docs/public-api.md) §2 に書いてある。

これが名詞/動詞ルール（plan.md §2.3-1）の具体例である。
「今何時か」は名詞で mc-sim にあり、「その時刻に世界が何をするか」は動詞でここにある。
分割線は「セーブファイルに要るか」——`timeOfDay` は要る、`isNight(0.9)` は要らない。

固定しているテスト（`test/day-night.test.ts`）:
`exports only functions and plain numbers — no Ref, no factory, no mutable cell`、
`REGRESSION: takes a fraction of the day, so no day length is duplicated here`、
`is the half of the day centred on the 0/1 boundary, exactly as mc-sim computes it`。

### stages/stage-ids.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `GAMEPLAY_STAGE_IDS` | **契約** | 所有する基本 stage 9 本の id。`blockStateRules` は `interactions` の後に走る。追加の brewing stage id は次行 |
| `BREWING_ADVANCE_STAGE_ID` | **契約** | `makeGameplayStages` が `interactions` の後に登録する coordinator-backed stage id |
| `UPSTREAM_STAGE_IDS` | 内部(可視) | 自分が名指しする他人の stage。レビュー対象として 1 箇所に集めてある |
| `EXPERIENCE_MODULE_STAGE_PREFIXES` | 内部(可視) | 兄弟宛エッジ検査用。テストの資産 |
| `OWN_STAGE_PREFIX` | 内部(可視) | 同上 |

### domain/frame-contract.ts（**kernel の資産のローカル再掲。バレルから re-export しない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `StageRegistration` | 非公開（所有者は kernel） | plan.md §4.1 逐語。`makeGameplayStages` の**戻り値の形**としてだけ観測される |
| `StageId` / `DeltaTimeSecs`（型 + Brand コンストラクタ） | 非公開（所有者は kernel） | kernel publish 時に import へ差し替え |
| `FrameServices` | 非公開（所有者は kernel） | ここでは `never`。§2 の意図的乖離 |

**`index.ts` はこのファイルから 1 つも re-export しない。**
所有していない語彙を公開 API に載せると、約束済みの削除が破壊的変更に化けるためである（§5 冒頭）。
消費者は同じ型を kernel から取る。構造的に同一なので、`makeGameplayStages` の戻り値は
kernel の `StageRegistration` に対してそのまま代入できる。

### domain/death-cause.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `DeathCause` | 内部(可視) | ローカライズ導入時に `mx-ui` との界面になる候補（[responsibility.md](./responsibility.md) §3-1） |
| `Damage` / `Vitals` | 内部(可視) | `cause` が必須なのが型の全目的（DN-GP-3） |
| `applyDamage` / `isDead` / `deathMessage` / `describeDeath` | 内部(可視) | 体力状態の正は `mc-sim`。ここにあるのはルールの純粋な核 |
| `DEATH_MESSAGES` / `MAX_HEALTH_POINTS` / `fullHealth` | 内部(可視) | |

### domain/environmental-contact-damage.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `resolveEnvironmentalContactDamage` | 内部(可視) | `Result.Result<EnvironmentalContactDamageStep, EnvironmentalContactDamageFailure>`。接触開始時は即時、その後は絶対 simulation elapsed time の 0.5 秒 cadence で成功値に最大 1 件のダメージを返す |
| `EnvironmentalContact` / `EnvironmentalContactBlock` | 内部(可視) | `lava` / `cactus` の接触セルと解決済みダメージ値。複数セルは最大値 1 件に集約し、同値は `lava` を選ぶ |
| `EnvironmentalContactDamageState` / `EnvironmentalContactDamageStep` | 内部(可視) | 状態は最後に発火した絶対時刻だけ。非接触で reset し、不正時刻は `EnvironmentalContactDamageFailure` を返す。有限な時刻の巻き戻しは新しい接触 cycle として即時発火する |
| `ENVIRONMENTAL_CONTACT_DAMAGE_CADENCE_SECS` / `INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE` | 内部(可視) | 0.5 / 初期状態 |

### domain/void-damage.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `resolveVoidDamage` | 内部(可視) | `(state, { feetY, gameMode }, simulationElapsedSecs)`。足元が y -64 より下なら進入時は即時、その後は 0.5 秒 cadence で `void` を 4 返す。ダメージを受けない game mode と奈落の外では状態を reset する |
| `VoidDamageElapsedSecs` / `VoidDamageExposure` / `VoidDamageState` / `VoidDamageStep` / `VoidDamageFailure` | 内部(可視) | 状態は最後に発火した絶対時刻だけ。非有限値と負の時刻は `InvalidVoidDamageInput` |
| `VOID_DAMAGE_AMOUNT` / `VOID_DAMAGE_BELOW_Y` / `VOID_DAMAGE_CADENCE_SECS` / `INITIAL_VOID_DAMAGE_STATE` | 内部(可視) | 4 / -64 / 0.5 / 初期状態 |

### domain/suffocation-damage.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `resolveSuffocationDamage` | 内部(可視) | `(state, { eyeBlocks, gameMode }, simulationElapsedSecs)`。`eyeBlocks` は目の高さで水平に ±`SUFFOCATION_EYE_HALF_WIDTH` の正方形が触れる、読み込み済みのセルのブロック。窒息する立方体のブロックが 1 つでもあれば進入時は即時、その後は 0.5 秒 cadence で `suffocation` を 1 返す。ダメージを受けない game mode と壁の外では状態を reset する |
| `SuffocationDamageElapsedSecs` / `SuffocationExposure` / `SuffocationDamageState` / `SuffocationDamageStep` / `SuffocationDamageFailure` | 内部(可視) | 状態は最後に発火した絶対時刻だけ。未登録のブロック、非有限値、負の時刻は `InvalidSuffocationDamageInput` |
| `SUFFOCATION_DAMAGE_AMOUNT` / `SUFFOCATION_DAMAGE_CADENCE_SECS` / `SUFFOCATION_EYE_HALF_WIDTH` / `INITIAL_SUFFOCATION_DAMAGE_STATE` | 内部(可視) | 1 / 0.5 / 0.24 / 初期状態 |

### domain/mob/creeper-fuse.ts（**Mob AI。状態は持たない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `stepCreeperFuse` | 内部(可視) | `(fuse, senses, dt) => { fuse, explosion }`。**全域・純粋**。`dt` は `DeltaTimeSecs`（brand が `NaN` と負値を構築時に拒否する） |
| `CreeperFuse` | 内部(可視) | `Dormant` / `Lit{burnedSecs}` / `Detonated` のタグ付きユニオン。**`Detonated` は終端** |
| `CreeperSenses` | 内部(可視) | フィールド 1 つ（`distanceToTargetBlocks`）。**このルールがホストに要求する費用の全部**である |
| `CreeperStep` / `DORMANT_FUSE` | 内部(可視) | |
| `CREEPER_IGNITION_RANGE_BLOCKS` / `CREEPER_FUSE_SECS` | 内部(可視) | 3 / 1.5。参照実装 `packages/entity/domain/mob/creeper-fuse.ts:14-15` |

**この 4 型のどこにも Mob の id が無い。** id は名簿への鍵であり、名簿は `mc-sim` の `EntityManager` である
（plan.md §7）。導火線は `domain/death-cause.ts` の `Vitals` と同じ立場の**値**であり、
ホストが持ち、ルールが変換する。

参照実装との意図的な相違が 2 つあり、どちらもファイル冒頭に理由が書いてある。
(1) 状態がユニオンであること（参照実装の `{fuseSecs, ignited}` は 2 つのフィールドが食い違える）、
(2) **爆発が遷移であって述語でないこと**——参照実装は `detonate` フラグを捨てて
（`entity-manager-update-maintenance.ts:36`）保存済みの数値を別ファイルで再判定しており、
「1 回だけ」を担保しているのは 3 つ目のファイルの `HashMap.remove` である。

### domain/mob/explosion.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `explosionDamageAt` | 内部(可視) | `Result.Result<Damage, ExplosionInputFailure>` を返す。成功値はダメージ量と cause を持つ（DN-GP-3） |
| `explosionDamageAmount` / `explosionRadius` | 内部(可視) | `Result.Result<number, ExplosionInputFailure>`。成功値はダメージ量または半径で、半径は `power * 2` |
| `Explosion` / `ExplosionSource` / `CREEPER_EXPLOSION_POWER` | 内部(可視) | 3。`Explosion` は**座標を持たない**（座標は mc-sim の事実で、ホストが既に持っている） |

**爆発は 2 つの半径を持つ。** ダメージは `power * 2` = 6 ブロック、クレーターは `floor(power)` = 3 ブロック。
クレーターは `interactions/` の爆発解決で実装済みである（`ChunkStoreApi` へ書き込み、
`disturb` で周辺の更新を通知する。DN-GP-1 の責務境界を守る）。

### domain/mob/hostile-spawn.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `canHostileSpawnAt` | 内部(可視) | 候補セルに `SpawnVerdict \| HostileSpawnInputFailure` を返す。通常の判定は `Spawn` または `Refused{reason}`、不正入力は型付きの失敗 |
| `SpawnCandidate` / `SpawnVerdict` / `SpawnRefusal` / `HostileSpawnInputFailure` | 内部(可視) | 候補、通常の判定と拒否理由、不正入力の失敗型を分けて扱う |
| `HOSTILE_SPAWN_MAX_BLOCK_LIGHT` | 内部(可視) | 7。判定は**厳密に大なり**（光度 7 はスポーンする） |
| `MIN_SPAWN_DISTANCE_BLOCKS` / `MAX_SPAWN_DISTANCE_BLOCKS` | 内部(可視) | 16 / 40。**両端とも含む**（参照実装の比較子が非対称で、オラクルだけがそれを言う） |

地面の判定は `domain/chunk-store-port.ts` の `validSpawnSurface`（kernel 能力表のミラー）であり、
**ブロック名の列挙ではない**。参照実装の Mob スポーナはそもそも地面を検査しておらず
（「上から最初の非 air」）、葉とガラスが地面として通っていた。
kernel 監査 §4.9 が `solid` への統合を禁じている理由がその行である。

### domain/mob/mob-drop.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `rollMobDrop` / `rollMobDrops` | 内部(可視) | **ロールは引数**（`[0,1)`）。ドメインに `Math.random()` は 1 つも無く、`test/mob.test.ts` がソース走査で固定する |
| `dropPasses` | 内部(可視) | 参照実装 `drop.ts:14-16` の逐語。比較は厳密 |
| `mobXpReward` | 内部(可視) | XP の**量**はルール、XP の**残高**は mc-sim（plan.md §7） |
| `MobDropRule` / `MobDrop` / `MobKill` / `DropRolls` / `LOWEST_ROLLS` | 内部(可視) | `MobKill` は `Slain{lootingLevel}` か `SelfDestruct` |
| `CREEPER_DROPS` / `CREEPER_XP_REWARD` | 内部(可視) | 火薬 1 個 / 5。`item` の型は **kernel の `ItemType`**（`domain/item-vocabulary.ts` 経由） |
| `GHAST_DROPS` / `GHAST_XP_REWARD` | 内部(可視) | 火薬 1 個 / 5。参照実装 `mobs/ghast.ts:16-17`。**同じ名前を 2 体が共有する**のが語彙の効いている証拠 |
| `BLAZE_DROPS` / `BLAZE_XP_REWARD` | 内部(可視) | プレイヤーによる討伐時に `blaze_rod` 0〜1 個。Looting レベル n では 0〜(1+n) 個。経験値は 10 |

**自爆したクリーパーは何も落とさない。** 参照実装ではこれはどこにも書かれておらず、
2 つのファイルの実行順から落ちてくる（`entity-manager-combat.ts:56-64` が
ドロップ経路より先にエンティティを削除する）。挙動は正しく、機構は偶然なので、ここでは引数の場合分けにしてある。

### domain/mob/enderman-teleport.ts（**位置を持たないテレポート**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `endermanTeleportUrge` | 内部(可視) | `Stay` か `Teleport{reason, anchor}`。**被弾分岐は短絡する**（被弾してロールに失敗したら、40 フレーム動けていなくても動かない） |
| `endermanTeleportOffset` | 内部(可視) | 16 回まで試して**最初に 8..32 ブロックに入った変位**を返す。ロールが尽きたら探索終了 |
| `TeleportOffset` | 内部(可視) | `{xBlocks, zBlocks}`。**`y` が無い** |
| `TeleportAnchor` / `TeleportReason` / `EndermanTeleportUrge` / `EndermanSenses` | 内部(可視) | `anchor` は `'self'`（逃走）か `'target'`（接近） |
| `ENDERMAN_TELEPORT_MIN_BLOCKS` / `..._MAX_BLOCKS` / `..._ATTEMPTS` | 内部(可視) | 8 / 32 / 16。両端とも含む |
| `ENDERMAN_DAMAGE_TELEPORT_CHANCE` / `..._CHASE_...` / `..._STUCK_TELEPORT_TICKS` | 内部(可視) | 0.3 / 0.05 / 40。最後だけ**秒でなくフレーム**で、それは参照実装のものである |

**座標が消えるのは発見であって妥協ではない。** 参照実装の `computeEndermanTeleportTarget` は
第 1 引数（エンダーマン自身の位置）を使っておらず（`enderman-teleport.ts:28` の `_position`）、
候補を `targetPosition + offset` で作って**その `targetPosition` に対して**距離を検査している（:37-43）ので、
検査している距離は生成した変位の大きさそのものである。位置は約分される。残るのが**変位**であり、
それがこのファイルである。参照実装のオラクルの期待値 `{x:116, y:64, z:-20}` は、
アンカー `{x:100,…}` にこのファイルの `{xBlocks:16, zBlocks:0}` を足した値に桁まで一致する。

**アンカーが答えの一部なのは、参照実装がそこで静かに間違えるからである。** 呼び出しは 2 箇所あり、
被弾側は自分の位置（`entity-manager-damage-enderman.ts:16-18`＝逃走）、追跡側は**プレイヤーの位置**
（`entity-manager-ai-enderman-teleport.ts:30-34`＝どれだけ離れていても 8..32 まで詰める接近）を渡す。
両者が別物であることはどこにも記録されていない —— それを決めている引数が、関数が無視している引数だからである。

### domain/mob/shulker-shell.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `stepShulkerShell` | 内部(可視) | `(shell, senses) => { shell, canFire }`。全域・純粋 |
| `ShulkerShell` | 内部(可視) | `Closed` / `Opening{openedTicks}` / `Open`。**カウンタは `Opening` の中にある**（参照実装は入力で受けて返さないので、ホストがリセットを忘れられる） |
| `shulkerShellArmorPoints` | 内部(可視) | 閉 20 / それ以外 0。**軽減後のダメージではなく点数**を返す |
| `shulkerWantsToTeleport` | 内部(可視) | 「殻を閉じる」条件と**同一の関数**。参照実装は同じ式を 2 度書いていて、一致する保証が無い |
| `SHULKER_OPENING_TICKS` / `SHULKER_CLOSED_ARMOR_POINTS` / `CLOSED_SHELL` / `ShulkerSenses` / `ShulkerStep` | 内部(可視) | 20 / 20 |

**参照実装のこの一群は、テスト以外のどこからも呼ばれていない。** スポーン輪番にシュルカーは居らず
（`mob-categories.ts:16-25`）、殻を進めるレーンも無い。だから矛盾が 2 つ生き残っている:
(1) `tickShulkerShell` は閉殻を `isInvulnerable: true` と言い、同じファイルの `computeShulkerShellDamage` は
20% を通す（20 点＝80% 減、`combat.config.ts:15-16`）。**移植したのは点数のほうで、フラグは捨てた** ——
先に読んだ呼び出し側が勝つ設計で、片方は Mob を不死にする。
(2) `SHULKER_FORCED_CLOSED_TICKS = 100` はどこからも参照されておらず、それが門番をする
`closeTicksRemaining` には生産者も減算もない。**移植しない**（両端とも発明することになる）。

### domain/mob/hostile-despawn.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `despawnVerdict` | 内部(可視) | `Result.Result<DespawnVerdict, DespawnVerdictFailure>`。成功値は `Keep` または `Despawn{reason}`。不正入力の検査は persistent 免除より先に走る |
| `DespawnCandidate` / `DespawnVerdict` / `DespawnReason` / `DespawnVerdictFailure` | 内部(可視) | `persistent` は Mob 名ではなく免除の旗。成功時の理由は `too-far`、`peaceful`、`natural` |
| `DESPAWN_DISTANCE_BLOCKS` | 内部(可視) | 128。**3D**で測る（スポーン帯は XZ のみ）。比較は厳密に大なりで、128 ちょうどは残る |

不正な距離や年齢、乱数値は `DespawnVerdictFailure` になる。距離の値が明示的に undefined なら `Keep` であり、`unmeasurable` という despawn 理由は返さない。

年齢と乱数値は呼び出し元が渡す。persistent、named、tamed の免除がなく、距離が 32 ブロックより大きく 128 以下、年齢が 600 tick より大きく、ロールが `1 / 800` 未満なら `natural` で despawn する。128 ブロックを超える場合は `too-far` になり、年齢とロールを省略した場合はランダム判定をしない。Peaceful は免除より先に判定する。

### domain/falling-block.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `disturb` / `takeBatch` / `settled` | 内部(可視) | **「世界を走査する」関数が存在しないこと**が API の要点（DN-GP-1） |
| `FallingBlockQueue` / `FallingBlockBatch` / `emptyFallingBlockQueue` | 内部(可視) | |
| `FALLING_BLOCK_MOVES_PER_TICK` | 内部(可視) | 32。参照実装の `FALLING_BLOCK_MAX_PER_TICK` と同値 |
| `planFallingBlockMoves` / `PlannedFallingBlockMove` | **契約** | ホスト所有の世界を変更せず、要求された target の上のブロックを 1 ブロック下へ移動する。`undefined` は未ロードまたは範囲外であり air ではないため、source/target のどちらでも移動しない。air / water / lava の replaceable target にだけ落下する。 |

### domain/fluid-frontier.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `splitBudget` / `carryOver` | 内部(可視) | 2 つに分けてあるのが要点（DN-GP-2） |
| `FluidKind` / `FluidWorkItem` / `FluidBudgetSplit` | 内部(可視) | 作業項目は `key`、`kind`、`deferred` だけを持つ |
| `transitionFluidCell` / `FluidCell` / `FluidProbe` | 内部(可視) | 1 セルの伝播。入力は世界から読んだ `level` で、`above` と `levelStep` を取る |
| `fluidLevelOf` / `isFluidSource` / `fluidLevelStep` / `maximumFluidLevel` | 内部(可視) | kernel の `level` の読み方と、横に広がる段の幅 |
| `DEFAULT_FLUID_FRONTIER_BUDGET` | 内部(可視) | 64。暫定値 |

流体が水源か流れかは block state の `level` だけで決まる。0 は水源、横の流れは
water と nether の lava が 1 ずつ最大 7、overworld と end の lava が 2、4、6、落下は
8 + 上のセルの `level % 8` である。水源でないセルは、真上に同じ流体があるか、
落下でなければ横の隣に `level % 8` が小さい同じ流体がある間だけ残る。落下でない
セルに支えが見つからず未ロードの隣があるときは、消さずに延期する。延期が上限に
達した項目は frontier から落ち、セルは残る。セルが消えるか固まると、下と横の同じ
流体の流れと、未ロードの隣を frontier に積む。水源は積まない。

`level` を持つ前に保存した流れは `level` 0 で入っているので、水源として扱う。

次 tick の frontier は `carryOver(frontier, split)` の戻り値だけを再投入する。
評価済み判定の identity は `(position key, fluid kind)` で、水と溶岩が同じ座標にある場合も区別する。

流体ステージが適用した更新は `drainFluidUpdates` でホストへ渡す。この操作は
outbox を空にする破壊的な読み出しで、同一プロセス内では **at-most-once** である。
永続化や配送確認を含む end-to-end の exactly-once 境界ではない。

### domain/interactions/use-bucket.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `useBucket(coordinator, store, fluidFrontier, request)` | **契約** | 持ち物と world cell を 1 回の commit で交換する。`store` は対象次元の `ChunkStoreApi` で、`level` の読み取りに使う。流れには `WrongTarget` を返し、何も変えない。読んだ block が observe と違えば `WorldChanged` |
| `isBucketCollectTarget(block, state)` | **契約** | 空の bucket が汲めるのは `level` 0 の water と lava だけ。host の照準もこれを使う |

### domain/interactions/break-block.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `breakBlock` / `BreakOutcome` / `planBreakBlock` / `BreakTransactionResult` | 内部(可視) | 旧 overload は `setBlock` の戻り値から結果を作る。transaction overload は WCC で cascade と owner state を同じ revision から計画する。context に `readBlockState` を渡すと、壊した block に掛かる壁の松明も cascade に含める |

legacy overload の `BreakOutcome` は `BlockWriteOutcome` と同じく全域である。`NothingThere`（= `Unchanged`）は
アイテムを生まず、チャンクを汚さず、落下ブロックの仕事も作らない。
固定しているテスト: `` REGRESSION: breaking air is `Unchanged` — no item, no dirty chunk, no falling-block work ``。

### domain/interactions/use-block.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `resolveBlockUse` / `isSuccessfulBlockUse` / `BlockUseOutcome` | **契約** | 読み取り結果を `ToggleLever` / `ToggleDoor` / `CycleRepeaterDelay` / `ToggleComparatorMode` / `OpenCraftingTable` / `NotLever` / `ChunkNotLoaded` / `OutOfWorld` にする純粋規則。ブロックもレバー状態も変更しない。ドアの開閉、repeater の遅延（1→2→3→4→1）、comparator のモードの切り替えは登録済みの `gameplay:block-state-rules` stage が行う |
| `isBlockStateUse` | 内部(可視) | block 状態を変える use かどうかを判定する |

ホストは `drainBlockUseResults` の成功結果のうち `ToggleLever` を受けて、自身が所有するレバーの `active` を反転する。作業台を開くホストは `requestBlockUse` を呼ぶ。成功結果の `OpenCraftingTable` で目標 `goal.1` の `open-crafting-table` が完了する。
その後、その状態を含む `RedstoneWorldSnapshot` を `mx-redstone` の
`RedstoneWorldRuntime.syncSnapshot` に渡し、通常どおり redstone stage を実行する。
現行の `mx-redstone` 公開 API にレバー専用の toggle 関数はなく、この snapshot 同期が正確な結線点である。

### domain/interactions/block-state-rules.ts

`index.ts` はこのモジュールを `export *` せず、下表の名前だけを列挙して export する。状態遷移の関数（`applyBlockStateRule`、`cropAgeAfterRandomTick` など）と chunk store 用の adapter はパッケージの export に含めない。

| export | 種別 | 備考 |
| --- | --- | --- |
| `BlockStateWorldPort` / `BlockStateRead` / `BlockStateWrite` / `BlockStateEdit` / `BlockStateCell` | **契約** | `GameplayBlockStateWorldApi.forDimension` が返す port と、その read/write が扱う型。状態の無い block の `BlockStateEdit` は `state` を持たない。`BlockId`、`BlockPosition`、`BlockStateValues` は mc-kernel の語彙を使う |
| `observeBlockState` / `BlockObservation` / `BlockObservationSchema` / `BlockObservationEncoded` | **契約** | 状態付き port から作物の年齢または End 枠の eye を観測する |
| `observeEndPortalEyes` / `EndPortalEyeCount` / `EndPortalEyeCountSchema` / `EndPortalEyeCountEncoded` / `EndPortalEyesObservation` / `EndPortalEyesObservationSchema` / `EndPortalEyesObservationEncoded` | **契約** | stronghold 中心の 12 枠を観測し、すべて読めた場合の eye 数または読めなかった理由を返す |
| `BlockStateRuleRequestId` / `BlockStateRuleRequest` / `BlockStateRuleResult` / `BlockStateRuleOutcome` / `BlockStateRuleFailure` / `BlockIdDecodeFailure` / `HorizontalBlockStateFacing` / `SaplingTreeSpaceStatus` / `SaplingTreeSpaceResult` | **契約** | `requestBlockStateRule` に渡す要求と、`drainBlockStateRuleResults` で受け取る結果の型 |
| `BlockStateRandomRoll` / `BlockStateRandomRollSchema` | **契約** | [0, 1) の有限数。作物の random tick、苗木の成長、骨粉の苗木判定に使う乱数 |
| `CropGrowthSpeedLevel` / `CropGrowthSpeedLevelSchema` | **契約** | 1 以上 10 以下の有限数。成長確率は `1 / (floor(25 / speedLevel) + 1)` |
| `BoneMealCropStages` / `BoneMealCropStagesSchema` | **契約** | 2 以上 5 以下の整数。骨粉 1 回で進む作物の段数 |
| `StairHitHeight` / `StairHitHeightSchema` | **契約** | [0, 1] の有限数。側面をクリックしたときのセル内の命中高さで、0.5 を超えると階段は上付きになる |

### domain/block-vocabulary.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `blockOfPlaceableItem` / `itemOfBlock` / `isPlaceableItem` / `PlaceableItemType` | **契約** | アイテムと設置ブロックの対応。通常は同名だが `redstone_dust` は `redstone_wire` を設置し、`redstone_wire` は `redstone_dust` を落とす |

### domain/entities/falling-block-move.ts（**バレルから re-export しない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `applyFallingBlocks` / `FallingBlockMoves` | 非公開 | `domain/falling-block.ts` が**予定**、こちらが**移動**。走査もダーティチャンネルの購読もしない（DN-GP-1 / DN-GP-11） |

### domain/block-position-key.ts（**バレルから re-export しない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `positionKeyOf` / `positionOfKey` / `above` / `below` | 非公開 | **プレースホルダ。** `PositionKey`（予定の語彙）と `BlockPosition`（世界の語彙）の唯一の接続点。エンコードを 1 箇所に閉じてあるのは、参照実装のように呼び出しごとに `${x},${y},${z}` と書くと、所有者のいないワイヤフォーマットができるからである |

### domain/chunk-store-port.ts（**バレルから re-export しない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `ChunkStore` / `ChunkStoreApi` / `BlockReading` / `BlockWriteOutcome` / … | 非公開（所有者は mc-worldgen） | mc-worldgen のサービスのミラー。**狭いミラーは静かな実行時ハザード**なので API 全体を写してある。`test/chunk-store-mirror.test.ts` がタグキーと形の両方を固定する |
| `fallsWhenUnsupported` / `isReplaceable` / `AIR_BLOCK_ID` | 非公開（所有者は kernel） | 能力表の再掲。ルールは**ブロックを名指ししない** — バイトを読んで表に尋ねる |

`makeGameplayStages` の型に `ChunkStore` が現れるため、このファイルは re-export していなくても
`api-lock.md` の "Supporting declarations" には載る（§2-2）。

### domain/item-vocabulary.ts（**バレルから re-export しない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `ITEM_TYPES` / `ItemType` | 非公開（所有者は kernel） | kernel `domain/item-type.ts` のミラー。`gunpowder` / `blaze_powder` は「Mob ドロップ。**ルールは mx-gameplay、語彙は kernel**」という注記つきで kernel の名簿に入った literal である |

ロスタ全体を写してあるのは、**部分ミラーは機械比較できない**からである
（`mc-dev-meta` の `pnpm check:mirrors` が `REPLACEABLE_IDS` の `lava` 欠落を見つけたのは集合ごと差分を取ったため）。
kernel が literal を**足す**分にはこちらが stale になるだけで壊れず、
こちらが名指ししている literal を kernel が**消した**ときだけ削除日に壊れる —— それは壊れるべき日である。
固定しているテスト: `REGRESSION: does not republish mc-kernel’s vocabulary as its own`。

### domain/position-key.ts（**バレルから re-export しない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `PositionKey` | 非公開 | **プレースホルダ。** 座標語彙は kernel の所有物なので、意図的に brand していない。`frame-contract.ts` と同じ理由でバレルには載せない |

### domain/entities/mob-frame.ts（**接合部**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `MobBehaviour` | **契約** | mc-sim の `S` を gameplay の entity behaviour union で具体化する型。ホストは `EntityManagerLayer` の型引数に使うため名前で import する（§2-3） |
| `repairMobBehaviour` | **契約** | mc-sim の `BehaviourRepair`。ロード経路が委譲する。kind ごとの shape を検査し、省略された旧フィールドだけを明示的な移行で補う。不正な保存値は `MobBehaviourRepairFault` で表す（§2-3） |
| `MobBehaviourRepairFault` / `isMobBehaviourRepairFault` | **契約** | `repairMobBehaviour` が返す型付き fault と、その判定関数 |
| `EndermanFlinch` / `STEADY_ENDERMAN` / `STRUCK_ENDERMAN` | 内部(可視) | 「直前に殴られたか」だけを持つ 2 タグの union。フィールドが無いので save が壊せる数値も無い。`resolveBlasts` が立て、次の `sweepMobs` が**決定に関わらず消費する**（殴打は 1 フレームのもの） |
| `CREEPER_KIND` / `ENDERMAN_KIND` | 内部(可視) | 本リポジトリが `EntityKind` を名指しする場所。mob spawn search が `MobSpawnAttempt.kind` を通して hostile kind を選び、上限は hostile kind の roster 全体に適用する。host からの `spawn` も利用できる |
| `CREEPER_MAX_HEALTH` / `MAX_HOSTILE_COUNT` | 内部(可視) | kind ごとの定数はルール層のもの（mc-sim §7-6）。`MAX_HOSTILE_COUNT` は `hostile-spawn.ts` が「mc-sim と一緒に到着する」と書いていた数 |
| `ENDERMAN_TELEPORT_ROLLS` | 内部(可視) | テレポート 1 回が引くロール数（16 試行 × 2）。**当たった試行数ではなく固定の予算を引く**ので、種の進み方は「テレポートしたか」だけに依存する |
| `MobSweep` | 内部(可視) | `sweepMobs` の戻り値。`{ blasts, attacks, teleports, faults, seed }` を持ち、個体ごとのルール失敗を `faults` で返す |
| `sweepMobs` / `resolveBlasts` / `applySpawnAttempts` | 内部(可視) | 1 フレーム＝ 2 sweep（ルールと爆風）＋ 候補ごとの spawn。ルールの選択は **behaviour のタグ**、その保証は **kind** ——両方要る。ルールの無い Mob は**共有された 1 個の `EntityStep`** を受け取る |
| `rollCasualtyDrops` / `rollSelfDestructDrops` / `rollDropsOfKind` / `dropRulesOfKind` / `dropRollsNeeded` | 内部(可視) | ドロップ表は kind → ルールの表。自爆が何も落とさないのは**ルールに訊いた結果**であって stage の仮定ではない |
| `distanceBetween` / `cellOf` | 内部(可視) | 測定。`Position`（連続）から `BlockPosition`（セル）へは `Math.floor` であって `Math.round` ではない |
| `Blast` / `MobCasualty` / `MobFrameSenses` / `BlastResolution` / `CasualtyDrops` / `MobSpawnAttempt` / `MobSpawnOutcome` | 内部(可視) | |

`Blast` が位置を持つのは、`domain/mob/explosion.ts` の `Explosion` が**意図的に持たない**からである
——「座標はホストの事実」であり、ここがそのホストである。

### domain/entities/mob-movement-world.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `MobMovementWorldAdapter` | **契約** | `planMobMovementRoster`に渡すmob移動用world portと、セル参照、問い合わせ失敗の確認、未ロードセルとの重なり判定をまとめた型 |
| `MobMovementWorldCell` | **契約** | `cellAt`が返すセルのunion。ロード済み、未ロード、worldの上限外、下限外を表す |
| `MobMovementWorldFailure` | **契約** | `cellAt`と`queryFailure`が扱う型付き失敗のunion。`_tag`で原因を判別する |
| `mobMovementWorldFromChunkWindow` | **契約** | `openChunkWindow`で開いた`ChunkWindow`からmob移動用world adapterを構築する |

mc-serverは、mc-worldgenの`ChunkStore`から`openChunkWindow`で開いた`ChunkWindow`を、この関数に渡す。1つのwindow（snapshot）につきadapterを1つ作る。`mobMovementWorldFromChunkWindow`は、成功したセルと最初の問い合わせ失敗をadapter内に保持する。`openChunkWindow`を通さずに作ったwindowではreaderが登録されないため、セル参照は`EntityWorldWindowUnavailable`で失敗する。失敗はセル参照の後に`queryFailure()`で確認できる。

### domain/entities/dropped-item.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `DroppedItemSpawn` | **契約** | `{ item, count, at, dimension?, durability?, eligibleFromFrame?, customName?, enchantments? }`。原因を限定しない地面アイテム生成要求。`eligibleFromFrame` 未指定なら即時取得できる。`dimension` は owner record にだけ保存され（roster 版は使わない）、統合の判定に使う。gameplay stage が owner へ書く経路はすべて 10 tick 後を指定する（下記） |
| `spawnDroppedItem` / `spawnDroppedItems` | **契約** | `DROPPED_ITEM_KIND` の entity を指定座標へ生成する汎用入口。複数版は入力順を保つ |
| `spawnMobDrop` / `spawnMobDrops` | **互換契約** | Mob drop の要求を汎用入口へ委譲する。戻り値は単数が `Effect<Entity<MobBehaviour>, DroppedItemSpawnError>`、複数が `Effect<ReadonlyArray<Entity<MobBehaviour>>, DroppedItemSpawnError>`。参照する `MobBehaviour` と失敗 union は本 PR で拡張されている |
| `pickupDroppedItems` / `DROPPED_ITEM_PICKUP_RADIUS` | **契約** | 範囲内かつ取得可能フレームに達した entity を inventory へ 1 回だけ渡す。`currentFrame` 未指定は従来どおり即時取得し、全量受理なら despawn、部分受理なら拒否された count だけを同じ entity に残す |
| `DroppedItemOwnerSnapshot` / `DroppedItemPickupRequest` / `DroppedItemPickupCommitIncomplete` / `DroppedItemPickup` / `DroppedItemPickupResult` と各 `Schema` | 内部(可視) | owner snapshot、pickup request、commit 結果を検査する |
| `droppedItemOwnerRegistration` / `droppedItemPickupOwnerRegistrations` / `pickupDroppedItemsCommitted` | 内部(可視) | dropped-item と player storage の候補を `WorldCommitCoordinator` の 1 回の commit で確定する。受理数は commit 後の dropped-item state から求める |

採掘と収穫の loot は、持ち物に空きがあっても全量を壊したセルの中央へ spawn する。持ち物へ入るのは拾ったときだけである。
同一フレームに複数セルを壊した場合も、各 drop は元のセルの中央に出る。

gameplay stage が地面アイテムを dropped-item owner へ追加する経路は、`eligibleFromFrame` に現在の tick + 10 を付ける。
対象は採掘と収穫、アイテム使用の overflow、Mob death（近接・TNT・爆発・火・飛び道具・Thorns）、プレイヤー死亡である。
`DropSelectedItem` による投擲だけは、従来どおり 40 tick を維持する。
`eligibleFromFrame` は session 内の tick カウンタ（起動時に 0 から数え直す）を基準にするため、`droppedItemOwnerRegistration` / `droppedItemPickupOwnerRegistrations` / `gameplayOwnerRegistrations` は初期 state を受け取るとき、全 record の `eligibleFromFrame` を捨てる。保存済みの地面アイテムは新しい session の最初の tick から取得できる。保存形式と schema は変えない。roster 版の `spawnDroppedItem(s)` と `spawnMobDrop(s)` は tick を持たないため、遅延が必要なら呼び出し側が `eligibleFromFrame` を渡す。

`gameplay:entities` は毎 tick の末尾に、静止している地面アイテムを統合する。静止とは、`velocity` を持たないか、3 成分の絶対値がいずれも軸ごとに 1e-6 以下であること（着地した投擲アイテムの速度は抗力で縮むだけなので、厳密に 0 になるのは千 tick 以上先になる）で、1 成分でもそれを超えれば動いている扱いで統合しない。
`dimension`、item、durability、customName、itemComponents、enchantments がすべて等しく、互いに 0.75 ブロック以内にある stack が対象で、
`dimension` を持たない record（古い保存データや、次元を特定できない経路）は、同じ座標でも別次元の stack と区別できないため統合しない。
gameplay stage の各経路は、採掘と収穫、アイテム使用の overflow、近接・TNT・爆発・火・飛び道具・Thorns の Mob drop、プレイヤー死亡のいずれも、プレイヤーまたは発生源の `dimension` を record に保存する。
合計は item の最大スタック数（`itemComponents.maxStackSize` があればその値）を超えない。
統合先は snapshot で先にある record で、id を引き継ぎ、位置は両者の個数による加重平均になる。
統合先は自分の `velocity`（ほぼ 0）を保つ。投擲アイテムは `itemComponents` を持つため、持たない採掘・Mob の drop とは統合しない。
`eligibleFromFrame` は大きいほう（未指定は即時取得可能として扱う）になる。
上限を超えた分は、元の位置と id のまま別の record に残る。
同じ tick の pickup 要求は統合より前に処理するため、統合が遅延中の stack を取得可能にすることはない。

### domain/frame-rolls.ts（**フレームに乱数が入る唯一の場所**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `nextRoll` / `drawRolls` / `normaliseSeed` | 内部(可視) | Lehmer/Park-Miller MINSTD。すべての中間値が double で厳密なのでエンジンに依らず同じ列になる |
| `DEFAULT_ROLL_SEED` / `RollDraw` / `RollBatch` | 内部(可視) | **literal であって時刻ではない**。同じシナリオの 2 回の実行が同じ数を引く（plan.md §5.1-3） |

`Math.random()` でも `Effect.Random` でも mc-sim のエンティティ上の生成器でもない理由は
ファイルヘッダに 4 行の表で書いてある。要点は `run` の文脈が kernel の `FrameServices`（今は `never`）であり、
そこに乱数サービスを要求することは kernel に 1.0.0 で凍結したい別名を広げさせることになる、というものである。
固定しているテスト: `` REGRESSION-PROOF BY SHAPE: nothing on the frame path reads a random number or a clock ``。

### domain/interactions/explosion-crater.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `craterRadius` / `craterCells` / `carveExplosionCrater` | 内部(可視) | **爆発の「もう一方の半径」**。ダメージは `power * 2` = 6、破壊は `floor(power)` = 3 |

`explosion.ts` が「クレーターはここではない。`ChunkStoreApi` を持つ `interactions/` の隣であり、
`disturb` に食わせなければ砂漠の下の爆発は砂を宙に残す」と書いた行き先そのものである。
`Written` になったセルだけを返すので、**空中の爆発はキューに何も入れない**。

### domain/vehicle/rail-shape.ts（**レールのトポロジ。速度も名簿も持たない**）

| export | 種別 | 備考 |
| --- | --- | --- |
| `resolveRailShape` | 内部(可視) | 周囲 4 方向のレールから形を決める全域関数。**import が 1 本も無い。** 最大 12 回、注入された述語を呼ぶだけで、`ChunkStoreApi` を名指さない |
| `RailShape` | 内部(可視) | `'ns'` / `'ew'` / `'curve'` / `'isolated'`。`'isolated'` は「分からない」ではなく「**何も拘束しない**」である |
| `IsRailAt` | 内部(可視) | `(wx, wy, wz) => boolean`。**注入される述語**で、`mc-physics` の `IsBlockSolid` と同じ形。ブロック ID を名指さずに済ませる仕掛けそのもので、呼び出し側は kernel の `railKind` から作る（plan.md §3.4） |
| `projectMinecartVelocity` | 内部(可視) | `RailShape` 上の水平速度を、その形に沿う向きへ投影する。速度の大きさは `Math.hypot` で保存し、`isolated` は入力をそのまま返す |

### domain/vehicle/rail-ascent.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `isAscendingAhead` | 内部(可視) | 向きの先・1 ブロック上にレールがあるか。**`isRailAt` をちょうど 1 回**呼ぶ。速度の形をした引数を取るが**大きさは答えに届かない**（[responsibility.md](./responsibility.md) §5-1。`test/rail.test.ts` が正の定数倍で固定） |
| `RAIL_HEADING_EPSILON` | 内部(可視) | `1e-9`。**転記であって正当化ではない**ことを定数の doc comment に明記してある。参照実装 `rail-shape.ts:74` に測定は無い |

> **`RAIL_CLIMB_SPEED` はここに無い。** これは速度そのものなので、消費者が揃う
> `mc-sim` 側の配線と一緒に来るべき値である。判断は [responsibility.md](./responsibility.md)
> §5 が唯一の記述で、§6 の基準に照らせば、今ここにあるのは `projectMinecartVelocity`
> までである。

### domain/enchantment.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `generateEnchantmentTableOffersForItem` / `enchantmentTableResultItemOf` | 内部(可視) | 渡された本棚数での item 固有の offer 生成と出力 item の対応を mc-sim に委譲する。任意の第 4 引数 `allows`（`EnchantmentTableFilter`）を渡すと、許可しない付呪を含む offer は levelCost と lapisCost を保ったまま許可された候補だけで選び直す。候補が無ければ `enchantments` は空になる。Interactions stage はこの adapter を使わず、`EnchantmentTableService` で offers を生成し適用する |
| `EnchantmentTableFilter` | 公開 | `(enchantment, item) => boolean`。付呪台が出してよい付呪を host が決める。未付呪の本では `item` に `'book'` が渡る |
| `applyEnchantmentOffer` | 公開 | offer を同じ seed と本棚数で再計算して照合し、通れば適用後の状態を返す。`allows` を付けて作った offer には、同じ `allows` を第 3 引数で渡す。渡さなければ `invalid_offer` になる |

### domain/interactions/advance-furnace.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `FurnaceAdvancePlan` / `FurnaceRuntimeOutcome` / `MAX_FURNACE_ADVANCE_SECS` / `furnaceAdvanceChanged` / `planFurnaceAdvance` / `applyFurnaceAdvance` / `advanceFurnaceRuntime` | 内部(可視) | mc-sim の `advanceFurnace` に渡す時間を最大 10 秒に制限し、host snapshot と plan の一致を確かめる |

### domain/brewing.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `BrewingBottleCollectionRequest` / `BrewingBottleCollectionResult` と各 `Schema` / `collectBrewingBottleWithStorage` | 内部(可視) | brewing bottle と player storage の変更候補を `WorldCommitCoordinator` の 1 回の commit で確定する |
| `potionItem` | 内部(可視) | `PotionType` から potion item への網羅的な対応表。brewing bottle を item id に写す単一の情報源で、interactions stage と共有する |

`speed_ii` / `speed_long` / `healing` / `healing_ii` の 4 種類は醸造でき、potion item として取り出せる。interactions stage の飲用経路は mc-sim の `potionEffectFor` がこれらの potion item に効果を定義するまで `PotionDrinkNotDrinkable` で拒否する。純粋関数 `drinkBrewingPotion` はこれらを `NoEffect` で拒否する。

### domain/interactions/fishing.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `castFishingWithService` / `biteFishingWithService` / `reelFishingWithService` | 内部(可視) | mc-sim の FishingService が公開する cast、bite、reel へ委譲する。`cancel` と経過時間を受け取る `advance` の service adapter はない |

### domain/entities/xp-orb.ts

| export | 種別 | 備考 |
| --- | --- | --- |
| `ExperienceOrbValue` / `ExperienceOrbAbsorption` / `ExperienceOrbVitalsOwnerSnapshot` / `ExperienceOrbAbsorptionFailure` / `ExperienceOrbAbsorptionCommitResultInvalid` と各 `Schema` / `ExperienceOrbOwnerSnapshotSchema` | 内部(可視) | XP 値、owner snapshot、吸収結果の shape を検査する |
| `vitalsOwnerRegistration` / `experienceOrbOwnerRegistration` / `createExperienceOrbValue` / `absorbExperienceOrb` | 内部(可視) | XP orb と vitals の候補を `WorldCommitCoordinator` の 1 回の commit で確定し、commit 後の state から event を作る |

### domain/mob/end-crystals.ts

| export | 分類 | 意味 |
| --- | --- | --- |
| `endCrystalsForSeed` | **契約** | seed の End の柱 10 本に 1 個ずつ結晶を返す。戻り値は `registerEndCrystals` にそのまま渡せる |

`position` は結晶の底面の中心 `(centerX + 0.5, height + 1, centerZ + 0.5)` で、次元は `end` である。`id` は `end-crystal:<centerX>:<centerZ>` で、柱の並び順が変わっても同じ柱を指す。`caged` は 10 個とも `false` である。kernel に鉄格子の block が無く、`caged: true` の結晶は壊せないためである。登録は既知の id を無視するので、繰り返し登録しても壊した結晶は戻らない。

### domain/mob/ender-dragon-encounter.ts

| export | 分類 | 意味 |
| --- | --- | --- |
| `enderDragonPositionAt` | **契約** | encounter の位相と経過秒から、`origin` を中心にした竜の位置を返す |

水平の半径は `circling` が 20、`perching` が 4、`charging` が 8 である。高さは `perching` が `origin.y + 4`、ほかは `origin.y + 12` である。撃破後（`dead`）は `circling` と同じ半径になる。戻り値に次元は無いので、`setDragonPosition` に渡すときは呼び出し側が `dimension: 'end'` を足す。

### stages/goal-observation.ts

| export | 分類 | 意味 |
| --- | --- | --- |
| `getGoalProgressView` / `GoalProgressView` / `GoalProgressViewSchema` / `GoalProgressViewEncoded` | **契約** | カタログにある目標 ID を検証し、その目標の達成済みステージを返す |

### stages/goal-progress-save.ts

| export | 分類 | 意味 |
| --- | --- | --- |
| `goalProgressSaveRegistration` / `GoalProgressSave` / `GoalProgressSaveSchema` | **契約** | 目標進行の版 1 の保存と検証済み復元 |

### domain/goal-catalog.ts

| export | 分類 | 意味 |
| --- | --- | --- |
| `GOAL_CATALOG` / `GoalCondition` / `GoalStage` / `GoalDefinition` | 契約 | 目標 1〜11 の段階と観測条件 |
| `GoalId` / `GoalStageId` / `GoalTextKey` / `GoalSignal` / `GoalThreshold` / `GoalThresholdSchema` / `GoalAssumption` | 契約 | 目標の定義を作るときに使う識別子、信号、閾値、仮定の型と検証 |
| `GoalObservation` / `GoalProgress` / `goalStageSatisfied` / `updateGoalProgress` / `goalComplete` | 契約 | 観測値、達成済み段階と完了判定 |

`goalStageSatisfied` は観測値が段階の条件を満たすかを返す。`updateGoalProgress` は各目標の達成済み段階 ID の集合を返し、`goalComplete` は全段階が済んだかを返す。初回の進捗には空のオブジェクト `{}` を渡す。呼び出し側が返された進捗を次の呼び出しまで保持する。保存形式と観測値の取得は定義していない。

アイテムの信号には所持数を渡す。出来事の信号には対応する出来事を観測したときの更新で 1 を渡す。信号がない場合は 0 と扱う。アイテムの入手経路は問わないため、ボーナスチェストのアイテムも段階の達成に使える。信号名と条件は `GOAL_CATALOG` の各段階に定義する。段階は順序に関係なく判定する。配列の順序は表示順とする。棒と木のツルハシは別々の観測として保持し、同時の所持を要求しない。

ネザーポータルの点火成功には `netherPortalLit`、ポータルを通ったネザー到着には `arrivedInNether`、エンド到着には `arrivedInEnd`、エンドからの帰還には `returnedFromEnd` を使う。目標 9 のエンダーパールとエンダーアイは、それぞれ一度に 12 個を所持したときに達成し、その後に数が減っても達成を保持する。

呼び出し側はプレイヤーの足元の高さにある隣接 4 方向の固体ブロック数と直上の固体ブロック数を渡す。4 方向すべてと直上 1 個を囲いとする基準は仮定である。ベッドを所持していても同じ段階を達成する。目標 3 で食べるものを調理した肉とする条件と、目標 5 のバケツを空のバケツに限る条件も仮定である。条件と閾値はカタログのデータにあり、呼び出し側が別の定義を渡せる。

## 6. 契約を足すときの基準

`makeGameplayStages` 以外を「契約」に昇格させてよいのは、
**他リポジトリが実際にそれを import する必要があると判明したとき**だけである。

そして、そう判明したときにまず疑うべきは昇格ではなく配置である。
他リポジトリが `mx-gameplay` の何かを欲しがっているなら、それはたいてい状態であり、
`mc-sim` か `mc-worldgen` に置くのが正しい（[responsibility.md](./responsibility.md) §3）。
`mx-gameplay` に第 2 の公開界面が生えるのは、名詞/動詞の線がずれた徴候である。


## Nether 要塞の湧き

blaze と wither_skeleton の自然な湧きは要塞の通路だけで起きる。総数上限の空きは要塞の候補が先に使う。要塞は、resident chunk に残る worldgen の `spawner` の印で見つける。ホストの登録と保存は要らない。

- 自然な湧き: 敵の探索のたびに、通路の床（プレイヤーから 24〜40 ブロック）へ最大 1 体を追加で提案する。
- spawner: プレイヤーが 16 ブロック以内にいると、400 tick ごとに半径 4 ブロックへ blaze を最大 4 体湧かせる。近くに 6 体いると増やさない。難易度の総数上限には数えるが縛られない (上限に達していても湧かせる)。peaceful では動かない。
- spawner は block を持たないので壊せない。待ち時間は保存しないので、読み込み直すと次の tick で再び湧く。

## 生成世界のレシピ

`makeGeneratedWorld` の `recipeTable` は、その世界の在庫が使う作業台のレシピ表である。渡した表は vanilla の表を置き換えるので、追加するホストは vanilla と合わせて渡す。省略すると vanilla の表になる。

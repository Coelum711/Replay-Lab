# Replay Lab 0.28 · 转盘历史 → Wheel Performance

Replay Lab can import the full JSON archive exported by the companion **恋综大逃杀 · 关系与事件模拟器** and append supported history records as `wheel` lines.

## Supported history records

- `single`: ordinary person wheel. Multi-person results become one wheel spin per person, without replacement.
- `draw`: two-slot event. A and B are replayed as separate weighted wheel steps. Records the simulator migrated from its old version (`note: "从旧版导入"`) have no `aId`/`bId`/`eventId`: A and B are found in `chars` by the names in the title `A → B`, and the event by the name in `detail`.
- `grouping` (批量分组, e.g. the daily 一日情侣): one line, one wheel per person in group order. Each wheel holds the people of this round not yet placed, with equal odds, because the simulator shuffles everyone evenly and cuts the order into groups. Once everyone left would land in the same group, or everyone left sits out, the rest are placed without spinning and the last wheel's note says so (`剩下的 A、B 自动进入第 6 组` / `剩下的 C 轮空`). The line text and `wheel.metadata.summary` list every group and the bench; `metadata.groups` / `metadata.bench` keep the ids. When the record carries the Replay快照版 `wheelSnapshot`, the pools come from its traced `shuffle-order` draws. If the event drew only some of the eligible people (参与人数 = 指定人数), who got to take part is not replayed; the wheels start from the people who did.
- `party`: participants are revealed one by one. The chosen event remains in the imported line title/provenance; Replay Lab does not fabricate a one-option event wheel because the archive does not preserve the exact historical eligible-event pool.
- relation records whose title contains `攻受锁定`: reconstructed as the three-way relationship wheel when enough pair metadata exists.

`roundrobin` (全员逐人抽取) records are skipped on purpose: they hold the 暗盘, whose results the audience is not meant to see. Other history record types are skipped rather than guessed.

## Historical result vs reconstructed wheel

The **result** is authoritative: Replay Lab always animates to the ids stored in the history record. It never rerolls an imported historical event.

The wheel sectors/weights are reconstructed from the exported archive's current `chars`, `singleWeights`, `events`, `members`, and where available `pairMeta`. The old simulator does not snapshot every candidate weight with every history entry, so if weights/status changed after the historical draw, the reconstructed sector sizes may differ from what was visible at that exact moment. Replay Lab preserves this distinction in source metadata instead of claiming otherwise.

## Runtime semantics

`WheelEvent.mode = "history"` means the result is predetermined and AUTO may continue after the animation. `mode = "interactive"` is reserved for a future player-driven random wheel and blocks AUTO until resolved.

import { Clock, Effect, Fiber, Option, Result } from "effect";
import type { Stream } from "stremio-addon-sdk";
import {
  AcquisitionEngine,
  addTransferTimeoutMs,
  inspectTransferFiles,
} from "./acquisition-engine.ts";
import {
  createDiscovery,
  discoveryBudgetMs,
  discoveryTargetId,
  readDiscoveryTarget,
  releaseDescription,
  seasonPackPrefix,
  type SeasonEpisode,
} from "./discovery.ts";
import { responseReserveMs } from "./discovery-engine.ts";
import { EngineError, transientEngineCode } from "./engine.ts";
import {
  createLibrary,
  filePlayback,
  LibraryError,
  startConversion,
} from "./library.ts";
import type { PlaybackResult } from "./playback-wait.ts";

export type Submission =
  | { transferId: bigint; episode?: SeasonEpisode }
  | { status: "unknown" | "reconnect" | "release-unavailable" };

const refusalClips = {
  stremio_folder_missing: "reconnect",
  putio_rate_limited: "release-unavailable",
  invalid_transfer_url: "release-unavailable",
} as const;

export const submissionBudgetMs =
  2 * discoveryBudgetMs + addTransferTimeoutMs + responseReserveMs;

const lookupGraceMs = 500;
const lookupFloorMs = 2_000;
const seasonLookupFloorMs = 5_000;

export const ownedPrefix = "owned:";
export function ownedFileId(releaseId: string) {
  if (!/^owned:[1-9][0-9]{0,18}$/.test(releaseId)) return undefined;
  const id = BigInt(releaseId.slice(ownedPrefix.length));
  return id <= 9223372036854775807n ? id : undefined;
}

const withinGrace = Effect.fn("Selection.withinGrace")(function* <A>(
  lookup: Fiber.Fiber<A> | undefined,
  startedAt: number,
  floorMs: number,
) {
  if (!lookup) return undefined;
  const now = yield* Clock.currentTimeMillis;
  const result = yield* Fiber.join(lookup).pipe(
    Effect.timeoutOption(Math.max(lookupGraceMs, startedAt + floorMs - now)),
  );
  yield* Fiber.interrupt(lookup);
  return Option.getOrUndefined(result);
});

export function createSelection(options: { base: string }) {
  const discovery = createDiscovery();
  const selectionUrl = (type: string, id: string, releaseId: string) =>
    `${options.base}/play/${type}/${encodeURIComponent(id)}/${encodeURIComponent(releaseId)}.m3u8`;
  const streams = Effect.fn("Selection.streams")(function* (input: {
    type: string;
    id: string;
  }) {
    const startedAt = yield* Clock.currentTimeMillis;
    const target = yield* discovery.resolveTarget(input);
    const canonical = discoveryTargetId(target);
    const play = (releaseId: string) =>
      selectionUrl(input.type, canonical, releaseId);
    const lookup =
      target.kind === "episode"
        ? yield* discovery.seasonPack(target).pipe(
            Effect.orElseSucceed(() => undefined),
            Effect.forkChild,
          )
        : undefined;
    const subject = yield* discovery.subject(target);
    const owned = Option.isSome(subject)
      ? yield* discovery.ownedVideos(subject.value).pipe(
          Effect.orElseSucceed(() => []),
          Effect.forkChild,
        )
      : undefined;
    const search = yield* Effect.result(discovery.releases(target, subject));
    if (
      Result.isFailure(search) &&
      (!(search.failure instanceof EngineError) ||
        !transientEngineCode(search.failure.code) ||
        !owned)
    )
      return yield* search.failure;
    const [videos, pack] = yield* Effect.all(
      [
        withinGrace(owned, startedAt, lookupFloorMs),
        withinGrace(lookup, startedAt, seasonLookupFloorMs),
      ],
      { concurrency: "unbounded" },
    );
    if (Result.isFailure(search) && !videos?.length)
      return yield* search.failure;
    const releases = Result.isSuccess(search) ? search.success : [];
    const rows: Stream[] = (videos ?? []).map((video) => ({
      name: "Play from put.io",
      title: video.name,
      url: play(`${ownedPrefix}${video.id}`),
      behaviorHints: { notWebReady: false },
    }));
    for (const release of releases
      .filter(({ id }) => id !== pack?.id)
      .slice(0, 100))
      rows.push({
        name: "Download to put.io",
        title: `${release.title}\n${releaseDescription(release)}`,
        url: play(release.id),
        behaviorHints: { notWebReady: false },
      });
    if (pack) {
      const details = [pack.resolution, pack.codec, pack.quality]
        .filter(Boolean)
        .join(" ");
      rows.push({
        name: "Download season to put.io",
        title: `Season ${pack.seasonNumber} pack${details ? ` · ${details}` : ""}\n${releaseDescription(pack)}`,
        url: play(`${seasonPackPrefix}${pack.id}`),
        behaviorHints: { notWebReady: false },
      });
    }
    return { streams: rows };
  });
  const submit = Effect.fn("Selection.submit")(function* (input: {
    type: string;
    id: string;
    releaseId: string;
  }) {
    const target = yield* discovery.resolveTarget(input);
    const release = yield* discovery.release(target, input.releaseId);
    const engine = yield* AcquisitionEngine;
    return yield* engine.addTransfer(release.url).pipe(
      Effect.map((transfer): Submission => ({
        transferId: transfer.id,
        episode: release.episode,
      })),
      // SAFETY: a lost response may still have created the transfer, so never retry it.
      Effect.catch((error) =>
        ["unauthenticated", "permission_denied", "invalid_config"].includes(
          error.code,
        )
          ? Effect.fail(error)
          : Effect.succeed<Submission>({
              status: error.reason ? refusalClips[error.reason] : "unknown",
            }),
      ),
    );
  });
  const status = Effect.fn("Selection.status")(function* (
    transferId: bigint,
    episode?: SeasonEpisode,
  ) {
    const engine = yield* AcquisitionEngine;
    const transfer = yield* engine.getTransfer(transferId);
    if (transfer.failed) return { status: "failed" } satisfies PlaybackResult;
    if (!transfer.isFinished)
      return { status: "pending" } satisfies PlaybackResult;
    const files = yield* inspectTransferFiles(transfer, {
      releaseInfo: episode !== undefined,
    }).pipe(
      Effect.catchTag("TransferTreeLimit", () => Effect.succeed(undefined)),
      Effect.catchTag("TransferFilesUntyped", () =>
        Effect.succeed("untyped" as const),
      ),
    );
    if (files === "untyped")
      return { status: "pending" } satisfies PlaybackResult;
    if (!files) return { status: "select-file" } satisfies PlaybackResult;
    const features = files.filter((video) => !video.sample);
    const candidates = episode
      ? features.filter(
          ({ releaseInfo: info }) =>
            info?.season === episode.season &&
            info.episode === episode.episode &&
            (!info.episodeEnd || info.episodeEnd === episode.episode),
        )
      : files.length === 1
        ? files
        : features;
    const file = candidates.length === 1 ? candidates[0] : undefined;
    if (!file)
      return {
        status: files.length ? "select-file" : "unavailable",
      } satisfies PlaybackResult;
    const playback = yield* createLibrary(file.parentId).playback({
      type: "movie",
      id: `chill:file:${file.id}`,
    });
    const url = playback.streams[0]?.url;
    if (url) return { url } satisfies PlaybackResult;
    const state =
      playback.state === "convertible"
        ? (yield* startConversion(file.id)).case
        : playback.state;
    return {
      status: state === "pending" ? "pending" : "unavailable",
    } satisfies PlaybackResult;
  });
  const owned = Effect.fn("Selection.owned")(function* (input: {
    type: string;
    id: string;
    fileId: bigint;
  }) {
    const { fileId } = input;
    if (input.id.startsWith("chill:file:")) {
      if (input.type !== "movie" || input.id !== `chill:file:${fileId}`)
        return yield* new LibraryError({ code: "invalid_request" });
    } else yield* readDiscoveryTarget(input);
    const playback = yield* Effect.gen(function* () {
      const resolved = yield* filePlayback(fileId);
      return resolved.case === "convertible"
        ? yield* startConversion(fileId)
        : resolved;
    }).pipe(
      Effect.catchIf(
        (error) => error instanceof EngineError && error.code === "not_found",
        () => Effect.succeed({ case: "unavailable" } as const),
      ),
    );
    return (
      playback.case === "ready"
        ? { url: playback.url }
        : { status: playback.case }
    ) satisfies PlaybackResult;
  });
  const libraryUrl = (fileId: bigint) =>
    selectionUrl("movie", `chill:file:${fileId}`, `${ownedPrefix}${fileId}`);
  return { streams, submit, status, owned, libraryUrl };
}

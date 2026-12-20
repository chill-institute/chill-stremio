import type {
  FindOwnedVideosResponse,
  GetMoviesResponse,
  GetTVShowsResponse,
  GetTVShowDetailResponse,
  GetTVShowSeasonResponse,
  GetTVShowSeasonDownloadsResponse,
  SearchResponse,
  SearchWait,
} from "@chill-institute/contracts/chill/v4/api_pb";
import { Clock, Context, Effect, Layer } from "effect";
import { movieMetadata } from "./cinemeta.ts";
import {
  createEngineRpc,
  EngineError,
  engineTimeoutMs,
  type EngineAuth,
} from "./engine.ts";

export class DiscoveryEngine extends Context.Service<
  DiscoveryEngine,
  {
    getMovieMetadata(
      imdbId: string,
    ): Effect.Effect<{ title: string; year: number } | null, EngineError>;
    getMovies(): Effect.Effect<GetMoviesResponse, EngineError>;
    getTVShows(): Effect.Effect<GetTVShowsResponse, EngineError>;
    getTVShowDetail(
      imdbId: string,
    ): Effect.Effect<GetTVShowDetailResponse, EngineError>;
    getTVShowSeason(
      imdbId: string,
      seasonNumber: number,
    ): Effect.Effect<GetTVShowSeasonResponse, EngineError>;
    getTVShowSeasonDownloads(
      imdbId: string,
      seasonNumber: number,
    ): Effect.Effect<GetTVShowSeasonDownloadsResponse, EngineError>;
    search(
      query: string,
      wait: SearchWait,
    ): Effect.Effect<SearchResponse, EngineError>;
    findOwnedVideos(request: {
      title: string;
      year: number;
      season?: number;
      episode?: number;
    }): Effect.Effect<FindOwnedVideosResponse, EngineError>;
  }
>()("chill-stremio/DiscoveryEngine") {}

export const DiscoveryDeadline = Context.Reference<number>(
  "chill-stremio/DiscoveryDeadline",
  { defaultValue: () => Number.POSITIVE_INFINITY },
);

export const responseReserveMs = 500;

export const engineTimeout = Effect.fn("Engine.timeout")(function* (
  limitMs: number,
) {
  const remaining =
    (yield* DiscoveryDeadline) -
    (yield* Clock.currentTimeMillis) -
    responseReserveMs;
  const timeoutMs = Math.floor(Math.min(limitMs, remaining));
  if (timeoutMs < 1)
    return yield* new EngineError({ code: "deadline_exceeded" });
  return timeoutMs;
});

export function discoveryEngineLayer(configuration: EngineAuth) {
  return Layer.effect(
    DiscoveryEngine,
    Effect.gen(function* () {
      const rpc = yield* createEngineRpc(configuration);
      const call = Effect.fn("DiscoveryEngine.call")(function* <A>(
        run: (options: {
          signal: AbortSignal;
          headers: Record<string, string>;
          timeoutMs: number;
        }) => Promise<A>,
      ) {
        const timeoutMs = yield* engineTimeout(engineTimeoutMs);
        return yield* rpc.call((options) => run({ ...options, timeoutMs }));
      });
      const movies = yield* Effect.cached(
        call((options) => rpc.client.getMovies({}, options)),
      );
      return DiscoveryEngine.of({
        getMovieMetadata: (imdbId) => movieMetadata(imdbId),
        getMovies: () => movies,
        getTVShows: () => call((options) => rpc.client.getTVShows({}, options)),
        getTVShowDetail: (imdbId) =>
          call((options) => rpc.client.getTVShowDetail({ imdbId }, options)),
        getTVShowSeason: (imdbId, seasonNumber) =>
          call((options) =>
            rpc.client.getTVShowSeason({ imdbId, seasonNumber }, options),
          ),
        getTVShowSeasonDownloads: (imdbId, seasonNumber) =>
          call((options) =>
            rpc.client.getTVShowSeasonDownloads(
              { imdbId, seasonNumber },
              options,
            ),
          ),
        search: (query, wait) =>
          call((options) => rpc.client.search({ query, wait }, options)),
        findOwnedVideos: (request) =>
          call((options) => rpc.client.findOwnedVideos(request, options)),
      });
    }),
  );
}

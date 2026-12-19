import { desktopRunPassed, type DesktopRunProof } from "./desktop-contract.ts";

export const hostedRequired = [
  "software-decoding",
  "ui-installation",
  "movie-discovery",
  "release-detail",
  "episode-context",
  "selected-download",
  "library-listing",
  "library-playback",
  "library-subtitles",
  "audio-pcm",
  "interrupted-playback-recovery",
  "recovery-failed",
  "recovery-unknown",
  "recovery-select-file",
  "exact-file-playback",
  "reconnect-notice",
  "one-transfer-per-selection",
] as const;

export interface HostedRunProof extends DesktopRunProof {
  hosted?: {
    engineCalls: {
      transfer: number;
      rejected: number;
      unauthenticated: number;
    };
    proxy: { manifest: number; stream: number };
    media: { cuts: number };
    adapterRestarts: number;
  };
}

export function hostedRunPassed(run: HostedRunProof) {
  return (
    desktopRunPassed(run) &&
    run.hosted !== undefined &&
    run.hosted.engineCalls.transfer === 4 &&
    run.hosted.engineCalls.rejected === 0 &&
    run.hosted.proxy.manifest >= 1 &&
    run.hosted.proxy.stream >= 1 &&
    run.hosted.engineCalls.unauthenticated >= 1 &&
    run.hosted.media.cuts >= 1 &&
    run.hosted.adapterRestarts === 1
  );
}

export const hostedHlsRequired = hostedRequired.filter(
  (name) =>
    ![
      "interrupted-playback-recovery",
      "recovery-failed",
      "recovery-unknown",
      "recovery-select-file",
      "exact-file-playback",
    ].includes(name),
);

export function hostedHlsRunPassed(run: HostedRunProof) {
  return (
    desktopRunPassed(run) &&
    run.hosted !== undefined &&
    run.hosted.engineCalls.transfer === 1 &&
    run.hosted.engineCalls.rejected === 0 &&
    run.hosted.proxy.manifest >= 1 &&
    run.hosted.proxy.stream >= 1 &&
    run.hosted.engineCalls.unauthenticated >= 1 &&
    run.hosted.adapterRestarts === 1
  );
}

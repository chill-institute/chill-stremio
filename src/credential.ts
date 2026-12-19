export const credentialPattern =
  /^v4\.local\.[A-Za-z0-9_-]{43,1015}(?:\.[A-Za-z0-9_-]{1,86})?$/;

export const isCredential = (value: string) => credentialPattern.test(value);

export const redactCredentials = (text: string) =>
  text.replace(
    /v4\.local\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g,
    "[credential]",
  );

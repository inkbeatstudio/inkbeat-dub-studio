/** Desktop app: model files are stored by the app (app://studio/__hf/…). transformers.js only treats http(s)
 * URLs as remote (it checks whether a model has a tokenizer / feature extractor with an https Range request),
 * so the library keeps its normal https://huggingface.co/ URLs and only the actual request is redirected. */
export const HF_ORIGIN = 'https://huggingface.co/';

export function rewriteHfUrl(input: string, host: string): string {
  return input.startsWith(HF_ORIGIN) ? host + input.slice(HF_ORIGIN.length) : input;
}

type Fetch = (input: any, init?: any) => Promise<any>;
export function redirectingFetch(base: Fetch, host: string): Fetch {
  return (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    return typeof url === 'string' && url.startsWith(HF_ORIGIN) ? base(rewriteHfUrl(url, host), init) : base(input, init);
  };
}

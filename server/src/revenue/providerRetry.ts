export const DEFAULT_PROVIDER_TIMEOUT_MS = 25000

/** Only idempotent reads retry temporary network/provider failures.
 * The timeout covers one attempt (headers and the body read that follows), so a slow
 * report such as Apple's finance file can get more time without slowing every other call. */
export async function fetchProviderReport(url:string, init:RequestInit={}, options:{fetcher?:typeof fetch;wait?:(ms:number)=>Promise<void>;timeoutMs?:number;attempts?:number}={}) {
 const fetcher=options.fetcher??fetch,wait=options.wait??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
 const isRead=(init.method??'GET').toUpperCase()==='GET';
 const attempts=isRead?Math.max(1,Math.min(options.attempts??3,3)):1;
 for(let attempt=0;attempt<attempts;attempt++) {
  init.signal?.throwIfAborted();
  // A caller signal (a per-order limit) still applies; an explicit timeoutMs adds a per-attempt bound.
  const signal=!init.signal?AbortSignal.timeout(options.timeoutMs??DEFAULT_PROVIDER_TIMEOUT_MS)
   :options.timeoutMs?AbortSignal.any([init.signal,AbortSignal.timeout(options.timeoutMs)]):init.signal;
  try {
   const response=await fetcher(url,{...init,signal});
   if(attempt===attempts-1||![408,429,500,502,503,504].includes(response.status))return response;
   const raw=response.headers.get('retry-after');
   const delay=raw?(/^\d+$/.test(raw)?Number(raw)*1000:Date.parse(raw)-Date.now()):NaN;
   if(Number.isFinite(delay)&&delay>5000)return response;
   // Workers allow six open connections per run; an unread retry body would hold one.
   await response.body?.cancel().catch(()=>{});
   await wait(Number.isFinite(delay)?Math.max(0,delay):500*2**attempt);
  } catch(error) {
   const retryable=error instanceof TypeError||((error instanceof Error||error instanceof DOMException)&&error.name==='TimeoutError');
   if(init.signal?.aborted||attempt===attempts-1||!retryable)throw error;
   await wait(500*2**attempt);
  }
 }
 throw new Error('Provider request did not complete');
}

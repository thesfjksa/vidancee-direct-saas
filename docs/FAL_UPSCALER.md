# Video upscaling and HD enhancement (fal.ai)

These features use the ByteDance Video Upscaler on fal.ai (`fal-ai/bytedance-upscaler/upscale/video`). WaveSpeed was removed.

## Setup

Admin → Provider → **Upscaler + HD enhancement · fal.ai**: paste the fal API key, keep the switch on, set **Max inflight upscales** (default 3) and **Customer credits per USD** (default 6037.7), then **Save settings**. **Check saved key** confirms fal accepts the key (fal has no balance API). The key can also come from the `FAL_KEY` environment variable on first start. Customer access for the Upscaler tab: Users → Sources → **fal.ai**.

fal price (per output second, at up to 30 fps): up to 1080p $0.0072, 2K $0.0144, 4K $0.0288. Part seconds count as a full second.

## MiniMax H3 Cinematic 1080p (upscaled)

In **Video Studio**, select **MiniMax H3 Cinematic** and **1080p (upscaled)**. The option requires active vgenv and fal access for the customer. One quote includes the vgenv 768p render and fal 1080p upscale. For 16–30 seconds, CMMTools checks vgenv’s live price and verifies the render price again before the paid vgenv request.

Both stages run under the original generation ID. The worker saves fal’s receipt and checks it after restart. When an upscale fails or returns an undersized video, the original is delivered as 768p and the exact upscale portion of the charged credits is refunded. Activity records `cinematic_upscale.accepted`, `cinematic_upscale.completed` or `cinematic_upscale.fallback`. If submission is interrupted before the fal receipt is saved, recovery delivers the original without sending another paid upscale.

The [production checkpoint](PROJECT_HANDOFF_2026-11-07.md#production-checkpoint--6-december-2026) records the live catalog check. The first authorized paid check should confirm the original vgenv task, saved fal receipt, final video dimensions and wallet ledger under the same CMMTools generation ID.

## HD enhancement in Video Studio (ArgoLink)

ArgoLink video models are offered at **720p** and **1080p** only. With fal configured, both are delivered as **1080p files**:

| Customer picks | ArgoLink renders | fal upscale |
| --- | --- | --- |
| 720p | 480p (768p on MiniMax H3) | to 1080p |
| 1080p | 720p (768p on MiniMax H3) | to 1080p |

The upscale request matches fal's defaults: `target_resolution: 1080p`, `enhancement_preset: general`, `fidelity: high`, fal's own frame rate. (A first attempt that asked for 720p with `scale_ratio: 1.5`, the `aigc` preset and 24 fps came back at 1296×744 with mangled small text; a 480p→1080p run with fal's defaults, made directly on fal by the owner, looked good.)

Customer price = ArgoLink's price for the render × ArgoLink credits per USD + fal's $0.0072 per second × fal credits per USD. Examples at the default rates for Seedance 2.0, 5 s: 720p = 1,600 + 218 = 1,818 credits; 1080p = 3,321 + 218 = 3,539 credits.

Flow (`src/argolink_queue.js`): ArgoLink renders → the render is stored → fal downloads it from a signed `/provider-outputs/{id}` link → the upscaled video replaces the render and the job completes. If fal is not configured, cannot start, or fails, the job completes with the render, its message says HD enhancement could not be applied, and the upscale part of the price is refunded.

Without a fal key, Video Studio renders 720p natively and offers 1080p only on models that render it.

## Seedance 2.5 backup renders

The same fal key also renders Video Studio's Seedance 2.5 while ArgoLink is out of credits (Seedance 2.5 text-, image- and reference-to-video on fal). See `docs/ARGOLINK.md` → Seedance 2.5 backup on fal.ai.

## Upscaler tab

Customers upscale a finished video or an uploaded MP4/MOV (up to 25 MB) to 1080p, 2K or 4K. The price comes from `POST /api/upscales/quote`; `POST /api/upscales` reserves the credits and queues a `fal` job (`src/upscale_queue.js`). A video already at or above the chosen size is refused. Failed jobs are refunded with fal's reason; a job still running after 3 hours is refunded.

## Not verified

No paid fal request was run from the development environment. Check the first HD job and the first upscale in the Generations tab.

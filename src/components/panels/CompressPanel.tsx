import { createSignal, createEffect, on, Show, For } from "solid-js";
import {
  files,
  selectedId,
  pushToast,
  upsertTask,
  faststartEnabled,
  persistSignal,
} from "../../store";
import { compressVideo, compressSuggest, CompressSuggestion } from "../../api";

const PRESETS = [
  { v: "veryslow", label: "极慢(最小)", desc: "编码最慢，同画质下压缩率最高、文件最小，适合不赶时间的一次性压制。" },
  { v: "slow", label: "慢", desc: "较慢，压缩率次高，体积与耗时的折中偏压。" },
  { v: "medium", label: "中", desc: "默认档，编码速度与压缩效率最平衡，日常首选。" },
  { v: "fast", label: "快", desc: "较快，压缩率略低，同 CRF 下文件稍大，适合快速出片。" },
  { v: "veryfast", label: "极快(最大)", desc: "最快，压缩率最低，同画质下文件最大，仅在对时间敏感时用。" },
] as const;

const SCALES = [
  { v: "original", label: "原始分辨率" },
  { v: "1080", label: "1080p" },
  { v: "720", label: "720p" },
  { v: "480", label: "480p" },
] as const;

export default function CompressPanel() {
  const [preset, setPreset] = persistSignal<string>("cb.compress.preset", "medium");
  const [crf, setCrf] = persistSignal<number>("cb.compress.crf", 23);
  const [scale, setScale] = persistSignal<"original" | "1080" | "720" | "480">(
    "cb.compress.scale",
    "original"
  );
  // 输出编码：h264(默认，浏览器/设备通用) | hevc(体积更小，仅部分设备可播) | webm(VP9，网页友好)
  const [vcodec, setVcodec] = persistSignal<"h264" | "hevc" | "webm">("cb.compress.vcodec", "h264");
  // 不同编码器的 CRF 刻度不可直接比较：VP9 范围 24-40、HEVC/H.264 范围 18-34，
  // 同“视觉质量”下 VP9 需要的 CRF 比 HEVC 高约 10，故默认拉开差距让体积接近。
  const crfRange = () =>
    vcodec() === "webm"
      ? { min: 24, max: 40, def: 38 }
      : vcodec() === "hevc"
      ? { min: 18, max: 34, def: 28 }
      : { min: 18, max: 34, def: 23 };
  createEffect(
    on(vcodec, () => {
      const c = crf();
      const r = crfRange();
      if (c < r.min || c > r.max) setCrf(r.def);
    })
  );
  const [busy, setBusy] = createSignal(false);

  // 智能建议由后端统一计算（/api/compress_suggest），前端不写死任何阈值
  const [suggestion, setSuggestion] = createSignal<CompressSuggestion | null>(
    null
  );
  const [sugLoading, setSugLoading] = createSignal(false);

  // 选中文件或切换输出编码时，实时拉取后端建议
  createEffect(() => {
    const fid = selectedId();
    const vc = vcodec();
    if (!fid) {
      setSuggestion(null);
      return;
    }
    setSugLoading(true);
    compressSuggest(fid, vc)
      .then((s) => setSuggestion(s))
      .catch(() => setSuggestion(null))
      .finally(() => setSugLoading(false));
  });

  const applySuggestion = () => {
    const s = suggestion();
    if (!s) return;
    setCrf(s.rec_crf);
    if (s.rec_scale !== "original") setScale(s.rec_scale as typeof scale);
    const parts = [`CRF ${s.rec_crf}`];
    if (s.rec_scale !== "original") parts.push(s.rec_scale_label);
    pushToast(`已应用：${parts.join(" · ")}，可再微调`, "info");
  };

  const submit = async () => {
    if (!selectedId()) {
      pushToast("请先在左侧选择一个视频", "error");
      return;
    }
    setBusy(true);
    try {
      const { task_id } = await compressVideo({
        file_id: selectedId()!,
        preset: preset(),
        crf: crf(),
        scale: scale(),
        vcodec: vcodec(),
        faststart: faststartEnabled(),
      });
      const f = files.find((x) => x.name === selectedId());
      upsertTask({
        task_id,
        name: `压缩 ${vcodec() === "webm" ? "VP9" : vcodec() === "hevc" ? "HEVC" : "H.264"} (${preset()}, CRF ${crf()})`,
        status: "running",
        progress: 0,
        created_at: Math.floor(Date.now() / 1000),
        kind: "compress",
        src_name: selectedId(),
        src_size: f?.size,
        src_size_human: f?.display_size,
        src_codec: f?.video_codec,
        src_resolution:
          f?.width && f?.height ? `${f.width}x${f.height}` : undefined,
      });
      pushToast("已提交压缩任务", "success");
    } catch (e) {
      pushToast("提交失败：" + (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="tab-panel two-col">
      <h2>压缩</h2>
      <p class="muted">降低码率/分辨率以减小文件体积，保持画质可控。</p>

      {/* 加载中提示 */}
      <Show when={sugLoading() && !suggestion()}>
        <div class="suggestion-bar suggestion-loading">
          <span class="suggestion-title">智能建议</span>
          <span class="s-note">分析中…</span>
        </div>
      </Show>

      <Show when={suggestion()} keyed>
        {(s) => (
          <div
            class="suggestion-bar"
            title={[
              ...s.tips,
              `预估输出：${s.src_size_human || "?"} → 约 ${s.est_out_human}（${s.est_up ? "增" : "省"}${Math.abs(s.est_saving)}%，仅供参考）`,
            ].join("\n")}
          >
            <span class="suggestion-title">智能建议</span>
            <span class="s-tag">输出 {s.out_codec === "webm" ? "VP9" : s.out_codec === "hevc" ? "HEVC" : "H.264"}</span>
            <span class="s-tag">
              质量 CRF <b>{s.rec_crf}</b>
            </span>
            <Show when={s.rec_scale !== "original"}>
              <span class="s-tag">{s.rec_scale_label}</span>
            </Show>
            <Show when={s.actual_crf !== s.rec_crf}>
              <span class="s-tag">
                {s.codec_label} 实际 ≈<b>{s.actual_crf}</b>
              </span>
            </Show>
            <span
              class="s-tag s-est"
              classList={{ up: s.est_up }}
              title="基于分辨率/CRF/编码的经验估算，仅供参考"
            >
              预估 {s.est_up ? "↑" : "↓"}
              {Math.abs(s.est_saving)}%
            </span>
            <span class="s-note">
              {s.summary} · {s.src_size_human || "?"} → 约 {s.est_out_human}
            </span>
            <button class="btn small" onClick={applySuggestion}>
              一键应用
            </button>
          </div>
        )}
      </Show>

      <div class="form-card compress-form">
        <div class="field col-span">
          <label>输出编码</label>
          <div class="seg">
            <button
              class={vcodec() === "h264" ? "active" : ""}
              onClick={() => setVcodec("h264")}
            >
              H.264 (通用·体积最大)
            </button>
            <button
              class={vcodec() === "hevc" ? "active" : ""}
              onClick={() => setVcodec("hevc")}
            >
              HEVC (体积最小)
            </button>
            <button
              class={vcodec() === "webm" ? "active" : ""}
              onClick={() => setVcodec("webm")}
            >
              WebM (VP9·接近HEVC)
            </button>
          </div>
          <p class="hint">
            H.264 兼容最好但体积最大；HEVC 体积最小（仅部分设备可播）；WebM/VP9 网页友好、体积接近 HEVC。详细对比见右侧压缩贴士。
          </p>
        </div>

        <div class="field col-span">
          <label>压缩预设</label>
          <div class="preset-row">
            <div class="seg">
              <For each={PRESETS}>
                {(p) => (
                  <button
                    class={preset() === p.v ? "active" : ""}
                    onClick={() => setPreset(p.v)}
                  >
                    {p.label}
                  </button>
                )}
              </For>
            </div>
            <div class="preset-info">
              <div class="preset-info-title">
                <b>{PRESETS.find((p) => p.v === preset())?.label ?? preset()}</b>
              </div>
              <p class="preset-info-desc">
                {PRESETS.find((p) => p.v === preset())?.desc}
              </p>
            </div>
          </div>
        </div>

        <div class="field">
          <label>质量 (CRF，越大文件越小)</label>
          <div class="range-row">
            <input
              type="range"
              min={crfRange().min}
              max={crfRange().max}
              value={crf()}
              onInput={(e) => setCrf(+e.currentTarget.value)}
            />
            <span class="range-val">{crf()}</span>
          </div>
          <Show when={vcodec() === "webm"}>
            <p class="hint">VP9 的 CRF 范围约 24-40（与 HEVC/H.264 刻度不同：同画质下需比 HEVC 高约 10，体积通常略大于 HEVC）</p>
          </Show>
        </div>

        <div class="field">
          <label>分辨率</label>
          <div class="seg">
            <For each={SCALES}>
              {(s) => (
                <button
                  class={scale() === s.v ? "active" : ""}
                  onClick={() => setScale(s.v as any)}
                >
                  {s.label}
                </button>
              )}
            </For>
          </div>
        </div>
        <div class="actions">
          <button class="btn" onClick={submit} disabled={busy()}>
            {busy() ? "提交中…" : "开始压缩"}
          </button>
        </div>
      </div>

      <aside class="panel-aside">
        <h4>压缩贴士</h4>
        <ul>
          <li><b>智能建议</b> 由后端按源视频参数计算，可直接「一键应用」。</li>
          <li><b>CRF</b> 越大文件越小，18~23 画质损失很小。</li>
          <li><b>同画质体积排序：HEVC &lt; WebM/VP9 &lt; H.264</b>
            <br />· <b>H.264</b>：兼容性最好（所有浏览器/设备可播），但体积最大。
            <br />· <b>HEVC</b>：体积最小（同画质约比 H.264 小 30%+），但仅 Safari/iOS 等部分设备可播。
            <br />· <b>WebM/VP9</b>：体积接近 HEVC、略大于 HEVC，网页友好，但仅 Chrome/Firefox/部分浏览器可播。
          </li>
          <li><b>VP9 vs HEVC</b>：同 CRF 下 HEVC 体积更小、编码更快；想让 VP9 体积接近 HEVC，需把 CRF 调高约 10（如 HEVC 28 ≈ VP9 38）。</li>
          <li>降分辨率（720p/480p）对减小体积最有效。</li>
        </ul>
        <div class="aside-note">
          提示：预估压缩率为经验估算，实际以任务结果为准。
        </div>
      </aside>
    </div>
  );
}

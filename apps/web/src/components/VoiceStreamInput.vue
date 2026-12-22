<template>
  <div class="voice-stream">
    <template v-if="phase === 'idle'">
      <button
        ref="anchorRef"
        type="button"
        class="vs-trigger"
        :title="usable ? '流式语音输入（右键打开设置）' : '语音服务未就绪，点击查看'"
        :aria-label="usable ? '流式语音输入' : '语音服务未就绪'"
        :disabled="disabled"
        @mousedown.prevent
        @click="onTriggerClick"
        @contextmenu.prevent="openSettings"
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0" />
          <path d="M12 18v3" />
        </svg>
      </button>
    </template>

    <template v-else-if="phase === 'feedback'">
      <div class="vs-row" data-phase="feedback">
        <button type="button" class="vs-icon-btn" :title="pending === '' ? '取消' : '丢弃'" :aria-label="pending === '' ? '取消' : '丢弃'" @click="discardFeedback">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12" /><path d="M18 6L6 18" /></svg>
        </button>
        <span class="vs-caption vs-error" :title="message">{{ message }}</span>
        <button v-if="pending !== ''" type="button" class="vs-text-btn" @click="insertPending">插入</button>
        <button v-else type="button" class="vs-icon-btn" title="重新录制" aria-label="重新录制" :disabled="disabled || !usable" @click="retry">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /></svg>
        </button>
      </div>
    </template>

    <template v-else>
      <div class="vs-row" :data-phase="phase">
        <button type="button" class="vs-icon-btn" title="取消" aria-label="取消" @click="cancel">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12" /><path d="M18 6L6 18" /></svg>
        </button>
        <span class="vs-dot" />
        <span class="vs-time">{{ formatDuration(seconds) }}</span>
        <span class="vs-meter"><span class="vs-meter-fill" :style="{ width: meterWidth }" /></span>
        <span ref="captionRef" class="vs-caption" :title="captionTitle">{{ caption }}</span>
        <span v-if="phase === 'polishing' && committed !== ''" class="vs-note">{{ t('polishing') }}</span>
        <button v-if="phase === 'recording'" type="button" class="vs-icon-btn vs-stop" title="停止" aria-label="停止" @click="stop">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3" /></svg>
        </button>
        <span v-else class="vs-spinner" />
      </div>
    </template>

    <Teleport to="body">
      <div v-if="settingsOpen" ref="popoverRef" class="vs-pop" role="dialog" aria-label="流式语音输入" :style="popStyle">
        <div class="vs-pop-head">
          <span>流式语音输入</span>
          <button type="button" class="vs-pop-close" title="关闭" aria-label="关闭" @click="settingsOpen = false">×</button>
        </div>
        <div v-if="!connected" class="vs-pop-status">无法连接后端语音服务，请检查后端是否仍在运行。</div>
        <div v-else-if="!available" class="vs-pop-status">
          {{ status?.reason || '本地 SenseVoice 模型未就绪' }}
          <template v-if="status?.missing?.length">（缺少：{{ status.missing.join('、') }}）</template>
        </div>
        <template v-else>
          <div class="vs-pop-row">
            <span class="vs-pop-label">识别引擎</span>
            <span>{{ status?.engine || 'SenseVoiceSmall (INT8)' }}</span>
          </div>
          <div class="vs-pop-row">
            <span class="vs-pop-label">识别语言</span>
            <select v-model="language" class="vs-select" @change="persistLanguage">
              <option v-for="item in languages" :key="item" :value="item">{{ languageLabel(item) }}</option>
            </select>
          </div>
          <div class="vs-pop-row">
            <span class="vs-pop-label" title="去掉口头禅、补标点后再写入输入框；会多等 1–3 秒。">停止后用大模型整理</span>
            <label class="vs-switch" title="去掉口头禅、补标点后再写入输入框；会多等 1–3 秒。">
              <input type="checkbox" :checked="polishEnabled && polishAvailable" :disabled="!polishAvailable" @change="onPolishToggle" />
              <span class="vs-switch-track"><span class="vs-switch-thumb" /></span>
            </label>
          </div>
          <div v-if="polishEnabled" class="vs-pop-note" :title="polishModelText">整理模型：{{ polishModelText }}</div>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { voice as apiVoice, VoiceStatusDTO } from '../api';
import {
  createVoiceSession,
  joinText,
  micErrorText,
  formatDuration,
  type VoiceSession,
} from '../voiceStream';

interface VoiceInsertion {
  value: string;
  start: number;
  end: number;
}

const props = defineProps<{
  agentId?: string;
  sessionKey?: string;
  disabled?: boolean;
  captureInsertion?: () => VoiceInsertion | null;
  insertText?: (text: string, span?: VoiceInsertion | null) => boolean;
}>();
const emit = defineEmits<{ (e: 'active-change', active: boolean): void }>();

const ZH: Record<string, string> = {
  requesting: '正在获取麦克风…',
  listening: '正在听，说完一句就出字…',
  finishing: '正在收尾…',
  empty: '没有识别到语音',
  conflict: '输入框已被修改，转写结果需要手动插入',
  polishing: '正在整理文字…',
  polishFailed: '整理失败，已插入识别原文：{message}',
  polishFallback: '整理未完成（{reason}），已插入识别原文',
  fallbackTruncated: '输出被截断',
  fallbackEmpty: '模型没有输出',
  fallbackShortened: '输出异常变短',
  fallbackTooLong: '原文过长',
  failed: '识别失败：{message}',
  interrupted: '识别中断：{message}',
  micUnsupported: '当前浏览器不支持麦克风采集',
  micPermission: '麦克风权限被拒绝',
  micMissing: '没有找到可用的麦克风',
  micInterrupted: '麦克风被中断',
  micEmpty: '没有采集到音频',
};
function t(key: string, vars?: Record<string, unknown>): string {
  let text = ZH[key] ?? key;
  if (vars) text = text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
  return text;
}
function fallbackText(reason: string): string {
  if (reason === 'truncated') return t('fallbackTruncated');
  if (reason === 'empty-output') return t('fallbackEmpty');
  if (reason === 'shortened') return t('fallbackShortened');
  if (reason === 'too-long') return t('fallbackTooLong');
  return reason;
}
function languageLabel(language: string): string {
  return ({ auto: '自动', zh: '中文', en: '英文', yue: '粤语', ja: '日语', ko: '韩语' } as Record<string, string>)[language] || language;
}
function errorText(error: unknown): string {
  const e = error as { message?: string; response?: { data?: { error?: string } } } | null;
  return e?.response?.data?.error || e?.message || '未知错误';
}

const LANGUAGE_KEY = 'aip-voice-stream:language';
const POLISH_KEY = 'aip-voice-stream:polish';
const anchorRef = ref<HTMLButtonElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);
const captionRef = ref<HTMLElement | null>(null);

const status = ref<VoiceStatusDTO | null>(null);
const connected = ref(true);
const language = ref<string>(readLanguage());
const polishEnabled = ref<boolean>(readPolish());
const settingsOpen = ref(false);
const popStyle = ref<Record<string, string>>({ left: '0px', top: '0px' });

const phase = ref<'idle' | 'requesting' | 'recording' | 'finishing' | 'polishing' | 'feedback'>('idle');
const message = ref('');
const committed = ref('');
const committedRef = ref('');
const pending = ref('');
const seconds = ref(0);
const level = ref(0);
const available = computed(() => status.value?.available === true);
const usable = computed(() => available.value && status.value?.engine !== undefined);
const polishAvailable = computed(() => status.value?.polishAvailable !== false);
const languages = computed(() => status.value?.languages?.length ? status.value.languages : ['auto', 'zh', 'en', 'yue', 'ja', 'ko']);
const polishInfo = computed(() => status.value?.polishInfo);
const polishModelText = computed(() => {
  const info = polishInfo.value;
  if (!info) return '…';
  if (!info.available) return info.message || '整理模型不可用';
  return `${info.provider || '?'} / ${info.model || '?'}`;
});

let sessionRef: VoiceSession | null = null;
let insertionRef: VoiceInsertion | null = null;
let generation = 0;
let stopping = false;
let timer: ReturnType<typeof setInterval> | null = null;
let startedAt = 0;

function readLanguage(): string {
  try { return localStorage.getItem(LANGUAGE_KEY) || 'auto'; } catch { return 'auto'; }
}
function readPolish(): boolean {
  try { return localStorage.getItem(POLISH_KEY) !== 'off'; } catch { return true; }
}
function persistLanguage(): void {
  try { localStorage.setItem(LANGUAGE_KEY, language.value); } catch { /* ignore */ }
}
function onPolishToggle(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  polishEnabled.value = checked;
  try { localStorage.setItem(POLISH_KEY, checked ? 'on' : 'off'); } catch { /* ignore */ }
}

const meterWidth = computed(() => `${Math.min(100, Math.round(Math.sqrt(level.value) * 180))}%`);
const caption = computed(() => {
  if (phase.value === 'requesting') return t('requesting');
  if (committed.value !== '') return committed.value;
  if (phase.value === 'recording') return t('listening');
  if (phase.value === 'polishing') return t('polishing');
  return t('finishing');
});
const captionTitle = computed(() => committed.value === '' ? caption.value : committed.value);

watch([committed, phase], async () => {
  await nextTick();
  if (captionRef.value !== null) captionRef.value.scrollLeft = captionRef.value.scrollWidth;
});
watch(phase, (value) => {
  emit('active-change', value !== 'idle' && value !== 'feedback');
});
watch(() => props.sessionKey, () => {
  resetAndCancel();
});
watch(() => props.agentId, () => {
  void refreshStatus();
});

async function refreshStatus(): Promise<void> {
  try {
    const data = await apiVoice.status(props.agentId);
    status.value = data;
    connected.value = true;
    if (!data.languages?.includes(language.value)) {
      language.value = data.languages?.includes('auto') ? 'auto' : (data.languages?.[0] || 'auto');
    }
  } catch {
    connected.value = false;
  }
}

function resetToIdle(): void {
  phase.value = 'idle';
  committed.value = '';
  committedRef.value = '';
  pending.value = '';
  message.value = '';
  seconds.value = 0;
  level.value = 0;
}

function stopTimer(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function startTimer(): void {
  stopTimer();
  startedAt = Date.now();
  seconds.value = 0;
  timer = setInterval(() => {
    seconds.value = Math.floor((Date.now() - startedAt) / 1000);
  }, 500);
}

function closeSession(): void {
  const session = sessionRef;
  sessionRef = null;
  if (session) {
    try { session.dispose(); } catch { /* ignore */ }
  }
  stopTimer();
}

function resetAndCancel(): void {
  generation += 1;
  stopping = false;
  closeSession();
  settingsOpen.value = false;
  resetToIdle();
}

function failWith(error: unknown): void {
  const keep = committedRef.value;
  const text = (error as { kind?: string } | null)?.kind !== undefined ? micErrorText(error) : errorText(error);
  if (keep.trim() !== '') {
    pending.value = keep;
    message.value = t('interrupted', { message: text });
  } else {
    message.value = t('failed', { message: text });
  }
  phase.value = 'feedback';
}

async function onTriggerClick(): Promise<void> {
  if (props.disabled) return;
  if (usable.value) await start();
  else await openSettings();
}

async function start(): Promise<void> {
  if (props.disabled || sessionRef !== null) return;
  settingsOpen.value = false;
  if (!usable.value) { await openSettings(); return; }
  const run = ++generation;
  stopping = false;
  insertionRef = props.captureInsertion?.() ?? null;
  committedRef.value = '';
  committed.value = '';
  pending.value = '';
  message.value = '';
  seconds.value = 0;
  level.value = 0;
  phase.value = 'requesting';
  const chosen = languages.value.includes(language.value) ? language.value : 'auto';
  const session = createVoiceSession({
    language: chosen,
    transcribe: (audioBase64, lang) => apiVoice.transcribe(audioBase64, lang),
    onLevel: (value) => { if (run === generation) level.value = value; },
    onText: (part) => {
      if (run !== generation) return;
      committedRef.value = joinText(committedRef.value, part);
      committed.value = committedRef.value;
    },
    onFailure: (error) => {
      if (run !== generation) return;
      sessionRef = null;
      session.dispose();
      failWith(error);
    },
  });
  sessionRef = session;
  try {
    await session.start();
  } catch (error) {
    session.dispose();
    sessionRef = null;
    if (run !== generation) return;
    failWith(error);
    return;
  }
  if (run !== generation) {
    session.dispose();
    return;
  }
  startTimer();
  phase.value = 'recording';
}

function cancel(): void {
  generation += 1;
  stopping = false;
  closeSession();
  pending.value = '';
  message.value = '';
  committed.value = '';
  committedRef.value = '';
  settingsOpen.value = false;
  resetToIdle();
}

async function stop(): Promise<void> {
  const session = sessionRef;
  if (session === null || phase.value !== 'recording' || stopping) return;
  stopping = true;
  const run = generation;
  phase.value = 'finishing';
  stopTimer();
  let text = '';
  try {
    text = await session.stop();
  } catch (error) {
    sessionRef = null;
    stopping = false;
    if (run === generation) failWith(error);
    return;
  }
  sessionRef = null;
  stopping = false;
  if (run !== generation) return;
  if (text.trim() === '') {
    message.value = t('empty');
    phase.value = 'feedback';
    return;
  }
  let polishFailure: unknown = null;
  let polishFallback: string | null = null;
  if (polishEnabled.value && polishAvailable.value) {
    phase.value = 'polishing';
    try {
      const result = await apiVoice.polish({ text, language: language.value, agentId: props.agentId });
      if (typeof result?.text === 'string' && result.text.trim() !== '') text = result.text.trim();
      if (typeof result?.fallback === 'string' && result.fallback !== '') polishFallback = result.fallback;
    } catch (error) {
      polishFailure = error;
    }
    if (run !== generation) return;
  }
  const inserted = props.insertText ? props.insertText(text, insertionRef) : false;
  if (!inserted) {
    pending.value = text;
    message.value = t('conflict');
    phase.value = 'feedback';
    return;
  }
  if (polishFailure !== null) {
    message.value = t('polishFailed', { message: errorText(polishFailure) });
    committed.value = '';
    committedRef.value = '';
    phase.value = 'feedback';
    return;
  }
  if (polishFallback !== null) {
    message.value = t('polishFallback', { reason: fallbackText(polishFallback) });
    committed.value = '';
    committedRef.value = '';
    phase.value = 'feedback';
    return;
  }
  resetToIdle();
}

function insertPending(): void {
  const text = pending.value;
  if (text === '' || !props.insertText) return;
  if (props.insertText(text, props.captureInsertion?.() ?? null)) {
    pending.value = '';
    resetToIdle();
  }
}

function discardFeedback(): void {
  generation += 1;
  pending.value = '';
  message.value = '';
  resetToIdle();
}

function retry(): void {
  resetAndCancel();
  void start();
}

async function openSettings(): Promise<void> {
  const wasOpen = settingsOpen.value;
  await refreshStatus();
  settingsOpen.value = true;
  await nextTick();
  positionPopover();
  if (wasOpen) return;
  window.addEventListener('resize', closeSettingsOnViewport, { passive: true });
  window.addEventListener('scroll', closeSettingsOnViewport, true);
  document.addEventListener('mousedown', closeSettingsOutside, true);
}

function closeSettingsOnViewport(): void {
  settingsOpen.value = false;
}
function closeSettingsOutside(event: MouseEvent): void {
  const target = event.target as Node | null;
  if (target !== null && (popoverRef.value?.contains(target) || anchorRef.value?.contains(target))) return;
  settingsOpen.value = false;
}
function removeSettingsListeners(): void {
  window.removeEventListener('resize', closeSettingsOnViewport);
  window.removeEventListener('scroll', closeSettingsOnViewport, true);
  document.removeEventListener('mousedown', closeSettingsOutside, true);
}
function positionPopover(): void {
  const anchor = anchorRef.value;
  const el = popoverRef.value;
  if (anchor === null || el === null) return;
  const rect = anchor.getBoundingClientRect();
  const margin = 8;
  const width = el.offsetWidth || 280;
  const height = el.offsetHeight || 200;
  const left = Math.max(margin, Math.min(rect.left - width, window.innerWidth - width - margin));
  const top = Math.max(margin, rect.top - margin - height);
  popStyle.value = { left: `${left}px`, top: `${top}px` };
}

watch(settingsOpen, (open) => {
  if (!open) removeSettingsListeners();
  else void nextTick(positionPopover);
});

function handleEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (phase.value === 'recording' || phase.value === 'requesting' || phase.value === 'finishing' || phase.value === 'polishing') {
    event.preventDefault();
    cancel();
  } else if (settingsOpen.value) {
    settingsOpen.value = false;
  }
}
function handleWindowBlur(): void {
  if (phase.value === 'recording') cancel();
}
function handleVisibility(): void {
  if (document.hidden && phase.value === 'recording') cancel();
}

onMounted(() => {
  void refreshStatus();
  window.addEventListener('blur', handleWindowBlur);
  document.addEventListener('visibilitychange', handleVisibility);
  document.addEventListener('keydown', handleEscape);
});
onBeforeUnmount(() => {
  cancel();
  settingsOpen.value = false;
  removeSettingsListeners();
  window.removeEventListener('blur', handleWindowBlur);
  document.removeEventListener('visibilitychange', handleVisibility);
  document.removeEventListener('keydown', handleEscape);
});
</script>

<style scoped>
.voice-stream { display: flex; align-items: center; justify-content: flex-end; min-width: 0; flex: 1; }
.vs-trigger { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #606266; opacity: .78; cursor: pointer; }
.vs-trigger:hover:not(:disabled) { background: #f2f6fc; opacity: 1; }
.vs-trigger:disabled { opacity: .35; cursor: default; }
.vs-row { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; max-width: 100%; padding: 2px 0; }
.vs-icon-btn { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 28px; height: 28px; padding: 0; border: 1px solid #dcdfe6; border-radius: 50%; background: transparent; color: #606266; cursor: pointer; }
.vs-icon-btn:hover:not(:disabled) { background: #f2f6fc; }
.vs-icon-btn:disabled { opacity: .4; cursor: default; }
.vs-stop { border-color: #e5484d; color: #e5484d; }
.vs-time { flex: 0 0 auto; font-size: 12px; font-variant-numeric: tabular-nums; color: #909399; }
.vs-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #c0c4cc; }
.vs-row[data-phase="recording"] .vs-dot { background: #e5484d; animation: vs-pulse 1.1s ease-in-out infinite; }
.vs-meter { flex: 0 0 44px; height: 4px; border-radius: 2px; background: #ebeef5; overflow: hidden; }
.vs-meter-fill { display: block; height: 100%; width: 0; border-radius: 2px; background: #409eff; opacity: .8; transition: width .08s linear; }
.vs-caption { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; font-size: 13px; color: #606266; }
.vs-caption.vs-error { color: #e5484d; }
.vs-note { flex: 0 0 auto; font-size: 12px; color: #909399; }
.vs-text-btn { flex: 0 0 auto; padding: 2px 10px; border: 1px solid #dcdfe6; border-radius: 999px; background: transparent; color: #606266; font-size: 12px; cursor: pointer; }
.vs-text-btn:hover { background: #f2f6fc; }
.vs-spinner { flex: 0 0 auto; width: 12px; height: 12px; border: 2px solid #dcdfe6; border-top-color: #606266; border-radius: 50%; animation: vs-spin .8s linear infinite; }
.vs-pop { position: fixed; z-index: 3000; box-sizing: border-box; width: 290px; padding: 11px 13px 12px; border: 1px solid #dcdfe6; border-radius: 8px; background: #fff; color: #303133; box-shadow: 0 8px 24px rgba(0,0,0,.14); font-size: 12px; line-height: 1.5; }
.vs-pop-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; font-size: 13px; font-weight: 600; color: #606266; }
.vs-pop-close { padding: 0 2px; border: 0; background: transparent; color: #909399; font-size: 16px; line-height: 1; cursor: pointer; }
.vs-pop-close:hover { color: #303133; }
.vs-pop-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 5px 0; }
.vs-pop-label { color: #606266; }
.vs-select { max-width: 120px; padding: 2px 6px; border: 1px solid #dcdfe6; border-radius: 5px; background: #fff; color: #303133; font-size: 12px; }
.vs-pop-note { margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #909399; font-size: 11px; }
.vs-pop-status { margin-top: 6px; color: #909399; font-size: 12px; }
.vs-switch { position: relative; display: inline-flex; flex: 0 0 auto; width: 34px; height: 18px; }
.vs-switch input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.vs-switch-track { position: absolute; inset: 0; border-radius: 9px; background: #c0c4cc; transition: background .16s ease; }
.vs-switch-thumb { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.25); transition: transform .16s ease; }
.vs-switch input:checked + .vs-switch-track { background: #409eff; }
.vs-switch input:checked + .vs-switch-track .vs-switch-thumb { transform: translateX(16px); }
.vs-switch input:disabled + .vs-switch-track { opacity: .4; }
@keyframes vs-pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(.75); } }
@keyframes vs-spin { to { transform: rotate(360deg); } }
</style>

// 兼容解析：部分本地模型（Qwen 系列、DeepSeek 等）会把工具调用以 XML/DSML 文本形式输出：
//   标准格式：<tool_call><function=xxx><parameter=a>1</parameter></function></tool_call>
//   DSML 格式：<｜｜DSML｜｜>...<｜｜DSML｜｜ invoke name="xxx">...<｜｜DSML｜｜ parameter name="xxx" ...>value</｜｜DSML｜｜ parameter>...</｜｜DSML｜｜ invoke>...</｜｜DSML｜｜>
// 当模型网关没有把它解析成 tool_calls 时，用它兜底转换。
import type { ToolCall } from './llm-gateway';

export interface ParsedXmlToolCalls {
  calls: ToolCall[];
  cleaned: string;
}

function parseScalar(raw: string): unknown {
  const s = (raw ?? '').trim();
  if (!s) return '';
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true';
  if (/^null$/i.test(s)) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
    try { return JSON.parse(s); } catch { /* 保留字符串 */ }
  }
  return s;
}

// 剥离残留的 XML/DSML 工具调用片段（完整块或未闭合的截断块）
export function stripToolCallXml(content: string): string {
  let out = (content ?? '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
    .replace(/<function=[^\s>]+\s*>[\s\S]*?<\/function>/g, '')
    // DSML 格式（含 calls wrapper）
    .replace(/<｜｜DSML｜｜[^>]*>[\s\S]*?<\/｜｜DSML｜｜[^>]*>/g, '')
    .replace(/<｜｜DSML｜｜\s*invoke[\s\S]*?<\/｜｜DSML｜｜\s*invoke>/g, '');
  // 检查残留的开始标记
  const idx1 = out.indexOf('<tool_call');
  const idx2 = out.indexOf('<｜｜DSML｜｜');
  const idx = Math.min(
    idx1 >= 0 ? idx1 : Infinity,
    idx2 >= 0 ? idx2 : Infinity
  );
  if (idx !== Infinity) out = out.slice(0, idx);
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

export function parseXmlToolCalls(content: string): ParsedXmlToolCalls {
  const src = content ?? '';
  // 检查两种格式
  const hasStdXml = src.includes('<tool_call');
  const hasDsml = src.includes('<｜｜DSML｜｜');

  if (!hasStdXml && !hasDsml) return { calls: [], cleaned: src };

  const calls: ToolCall[] = [];
  let cleaned = src;
  let n = 0;

  // 解析标准 XML 格式
  if (hasStdXml) {
    const callRe = /<tool_call>([\s\S]*?)<\/tool_call>/g;
    let m: RegExpExecArray | null;
    while ((m = callRe.exec(src)) !== null) {
      const body = m[1] ?? '';
      const fm = /<function=([^\s>]+)\s*>([\s\S]*?)<\/function>/.exec(body);
      if (!fm) continue;
      const name = fm[1].trim();
      const args: Record<string, unknown> = {};
      const pRe = /<parameter=([^\s>]+)\s*>([\s\S]*?)<\/parameter>/g;
      let pm: RegExpExecArray | null;
      while ((pm = pRe.exec(fm[2] ?? '')) !== null) {
        args[pm[1].trim()] = parseScalar(pm[2]);
      }
      calls.push({
        id: `xml_${Date.now().toString(36)}_${n++}`,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      });
      cleaned = cleaned.replace(m[0], '');
    }
  }

  // 解析 DSML 格式
  if (hasDsml) {
    // 匹配 DSML invoke 块
    const invokeRe = /<｜｜DSML｜｜\s*invoke\s+name="([^"]+)"\s*>([\s\S]*?)<\/｜｜DSML｜｜\s*invoke>/g;
    let m: RegExpExecArray | null;
    while ((m = invokeRe.exec(src)) !== null) {
      const name = m[1].trim();
      const body = m[2] ?? '';
      const args: Record<string, unknown> = {};

      // 解析 parameter 块
      const paramRe = /<｜｜DSML｜｜\s*parameter\s+name="([^"]+)"(?:\s+string="([^"]*)")?\s*>([\s\S]*?)<\/｜｜DSML｜｜\s*parameter>/g;
      let pm: RegExpExecArray | null;
      while ((pm = paramRe.exec(body)) !== null) {
        const paramName = pm[1].trim();
        const isString = pm[2] === 'true';
        const value = pm[3].trim();

        if (isString) {
          args[paramName] = value;
        } else {
          args[paramName] = parseScalar(value);
        }
      }

      calls.push({
        id: `dsml_${Date.now().toString(36)}_${n++}`,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      });
      cleaned = cleaned.replace(m[0], '');
    }

    // 清理残留的 DSML 标记
    cleaned = cleaned
      .replace(/<｜｜DSML｜｜[^>]*>/g, '')
      .replace(/<\/｜｜DSML｜｜[^>]*>/g, '');
  }

  return { calls, cleaned: cleaned.replace(/\n{3,}/g, '\n\n').trim() };
}

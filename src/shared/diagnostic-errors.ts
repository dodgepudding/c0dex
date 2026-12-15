import type { DiagnosticCategory, DiagnosticInput } from './diagnostics';

export interface DiagnosticClassification { category: DiagnosticCategory; retryable: boolean }

/** Classify transport errors without depending on any provider's wording or SDK. */
export function classifyDiagnostic(input: Pick<DiagnosticInput, 'message' | 'details' | 'source' | 'httpStatus'> | string): DiagnosticClassification {
  const value = typeof input === 'string' ? { message: input } : input;
  const text = `${value.message}\n${'details' in value ? value.details || '' : ''}`.toLowerCase();
  let status = 'httpStatus' in value ? value.httpStatus : undefined;
  // Error messages from Electron and app-server often contain a second JSON error.
  if (!status) {
    const found = text.match(/(?:"?(?:http_?status|status_?code|status)"?\s*[:= ]\s*|\bhttp(?:\/\d(?:\.\d)?)?\s+)([45]\d{2})\b/);
    if (found) status = Number(found[1]);
  }
  const result = (category: DiagnosticCategory, retryable = false): DiagnosticClassification => ({ category, retryable });
  if (/context[_ -]length[_ -]exceeded|maximum context|context (?:window|length|limit).*(?:exceed|full|overflow)|prompt.*(?:leaves no room|too long|too large)|too many (?:input )?tokens|上下文.{0,12}(?:超|满)|上下文长度/.test(text) || status === 413) return result('context_length', true);
  if (/invalid[_ -](?:api[_ -]?key|token)|expired[_ -]token|token.{0,15}expir|authentication|unauthenticated|unauthorized|authentication_error|api key.{0,25}(?:invalid|missing|incorrect)|身份验证|密钥.{0,10}(?:无效|过期)/.test(text) || status === 401) return result('authentication');
  if (/rate[_ -]limit|too many requests|quota[_ -]exceeded|insufficient[_ -]quota|exceeded.*quota|额度.{0,10}(?:不足|耗尽)|请求.{0,8}频繁/.test(text) || status === 429) return result('rate_limit', true);
  if (/model[_ -]not[_ -]found|invalid[_ -]model|unknown model|model.{0,100}(?:does not exist|not found|not available|not supported)|模型.{0,20}(?:不存在|不可用)/.test(text)) return result('model_not_found');
  if (/core.{0,25}(?:disconnect|exited|exit code|stopped|not running)|app[- ]server.{0,25}(?:disconnect|exited|stopped|closed|not connected)|(?:codex|child) process.{0,30}(?:exit|closed|crash|terminated|killed)|rpc.{0,15}(?:disconnect|closed|not running)|connection to (?:the )?(?:core|app[- ]server).{0,15}(?:lost|closed)|核心.{0,12}(?:退出|断开|停止)|process is not running/.test(text)) return result('core_disconnected', true);
  if (/permission denied|access denied|operation not permitted|eacces|eperm|sandbox.{0,20}(?:denied|violation)|not authorized to|权限.{0,15}(?:不足|拒绝|未授予)|没有.{0,6}权限/.test(text) || status === 403) return result('permission');
  if (/c0dex_(?:recovery|provider|home)_busy|already has an active task|(?:thread|chat|runtime|core).{0,35}(?:busy|active turn|running task)|cannot.{0,30}(?:while|during).{0,30}(?:running|active)|another request.{0,20}(?:running|progress)|正在.{0,8}(?:执行|运行)|任务.{0,10}运行中/.test(text)) return result('busy');
  if (/econnrefused|econnreset|enotfound|etimedout|ehostunreach|enetunreach|eai_again|fetch failed|network(?:error| error)|socket hang up|connection.{0,15}(?:refused|reset|timed out|closed|lost|aborted)|(?:request|connection|connect) timeout|timed out|tls|certificate|网络.{0,12}(?:断|失败|异常)|连接.{0,10}(?:失败|超时)/.test(text) || (status !== undefined && status >= 500)) return result('network', true);
  if (/invalid.{0,20}(?:base ?url|endpoint|configuration|config)|(?:missing|no).{0,20}(?:provider|model|api key|configuration)|provider.{0,30}(?:not configured|not found|removed)|unsupported.{0,20}(?:protocol|endpoint|parameter)|not a git repository|enoent|no such file or directory|配置.{0,10}(?:无效|缺失|错误|不存在)/.test(text) || status === 404) return result('configuration');
  return result('unknown');
}

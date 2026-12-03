/** Public PAYG bill projections; raw identities and credentials remain internal. */
export type BillingPaygGranularity = 'month' | 'day';
export type BillingPaygValue = string | number | boolean | null;
export type BillingPaygFilter = string | readonly string[];

/** Account-history options are a discovery aid, not an exhaustive validation list. */
export interface BillingFilterOptions {
  items: Array<{ code: string; name: string; description?: string }>;
}

export const BILLING_FILTER_DIMENSIONS = {
  service: 'COMMODITY_CODE',
  model: 'BASE_MODEL',
  'api-key': 'API_KEY_ID',
  'production-step': 'MAAS_TYPE',
  'fee-type': 'LINE_ITEM_CATEGORY',
} as const;
export type BillingFilterSelector = keyof typeof BILLING_FILTER_DIMENSIONS;
export type BillingFilterDimension = (typeof BILLING_FILTER_DIMENSIONS)[BillingFilterSelector];

export interface BillingPaygOptions {
  granularity: BillingPaygGranularity;
  from?: string;
  to?: string;
  service?: BillingPaygFilter;
  model?: BillingPaygFilter;
  apiKeyId?: BillingPaygFilter;
  workspaceId?: string;
  feeType?: BillingPaygFilter;
  productionStep?: BillingPaygFilter;
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}

export interface NormalizedBillingPaygOptions extends BillingPaygOptions {
  from: string;
  to: string;
  page: number;
  pageSize: number;
}

export interface BillingPaygDiagnostic {
  api: string;
  errorCode: string;
  errorMessage: string;
}

export interface BillingPaygMonthItem {
  billingMonth: string | null;
  serviceName: string | null;
  /** Frontend override or API name; serviceName retains its legacy machine projection. */
  serviceDisplayName?: string | null;
  model: string | null;
  payableAmount: string | null;
  currency: string | null;
}

export interface BillingPaygDayItem extends BillingPaygMonthItem {
  billItemId: string;
  billDate: string | null;
  tokenType: BillingPaygValue;
  /** Optional human label; tokenType retains the original machine value. */
  tokenTypeName?: string;
  usageQuantity: string | number | null;
  usageUnit: string | null;
  workspaceName: string | null;
  apiKeyDescription: string | null;
  apiKeyId: string | null;
  /** Raw returned category; it need not equal a fee filter option code. */
  feeType: string | null;
  /** Console label; null means the returned name is unavailable. */
  feeTypeName?: string | null;
  contextLength: BillingPaygValue;
  thinkingEnable: BillingPaygValue;
  inferenceType: BillingPaygValue;
  jobName: string | null;
  /** Console production-step label; task/library identity remains taskOrLibraryId. */
  productionSteps: string | null;
  /** Stable MaasType code accepted by --production-step. */
  productionStepCode?: string;
  region: string | null;
  listPrice: string | null;
  subscriptionDeduction: string | null;
  discountAmount: string | null;
  couponAmount: string | null;
  usageType: string | null;
  taskOrLibraryId: string | null;
  taskOrLibraryName: string | null;
  autoModelMode: BillingPaygValue;
  duration: string | number | null;
  durationUnit: string | null;
}

export interface BillingPaygBreakdown {
  /** RegionName shared by all source rows; unavailable or mixed regions remain null. */
  region?: string | null;
  period: { from: string; to: string };
  items: Array<BillingPaygMonthItem | BillingPaygDayItem>;
  pagination: { page: number; pageSize: number; totalCount: number; hasMore: boolean };
  collectionCompleteness: 'complete' | 'page';
  diagnostics?: BillingPaygDiagnostic[];
}

export type BillingPaygNameKind = 'finetune' | 'knowledgebase' | 'memory';

/** Verified metadata only; unknown product codes must not select a name API. */
export interface BillingPaygNameMetadata {
  serviceAliases?: ReadonlyMap<string, string>;
  objectKinds?: ReadonlyMap<string, BillingPaygNameKind>;
  objectKindPrefixes?: ReadonlyMap<string, BillingPaygNameKind>;
}

export const BILLING_FINE_TUNE_NAME_API =
  'zeldaHttp.dashscopeFinetune./zelda/api/v1/finetune/job/list';
export const BILLING_MEMORY_NAME_API = 'zeldaEasy.broadscope-bailian.memory-library.getLibrary';
export const BILLING_PAYG_SERVICE_ALIASES = new Map([
  ['sfm_ragserviceinstance_public_cn', 'Knowledge Base (RAG)'],
  ['agent_memory_public_cn', 'Agent Memory Storage'],
  ['sfm_plugin_public_cn', 'MCP'],
  ['sfm_deployment_public_cn', 'Reserved Capacity'],
  ['sfm_cmaas_public_cn', 'Confidential Inference'],
  ['sfm_training_public_cn', 'Model Training'],
  ['sfm_inference_public_cn', 'Model Inference'],
  ['sfm_inferenceOmni_public_cn', 'Qwen Omni Models'],
  ['sfm_inferenceQwenAudio_public_cn', 'Qwen Audio Models'],
  ['sfm_inferenceFunAudio_public_cn', 'FunAudio Models'],
  ['sfm_inferenceWan_public_cn', 'Wan Models'],
  ['sfm_inferenceDomain_public_cn', 'Domain Models'],
  ['sfm_inferenceVector_public_cn', 'Embedding and Reranking Models'],
  ['sfm_inferenceThirdParty_public_cn', 'Third-party Models'],
  ['sfm_inferenceHH_public_cn', 'Happy Models'],
  ['fc_session_public_cn', 'Sandbox'],
]);

/** Existing exact-code display overrides confirmed in the domestic frontend. */
export const BILLING_PAYG_SERVICE_LABELS = new Map([
  ['sfm_ragserviceinstance_public_cn', '知识库（RAG）'],
  ['agent_memory_public_cn', 'Agent记忆存取服务'],
  ['sfm_plugin_public_cn', 'MCP'],
  ['sfm_deployment_public_cn', '容量预留'],
  ['sfm_cmaas_public_cn', '机密推理服务'],
  ['sfm_training_public_cn', '大模型训练'],
  ['sfm_inference_public_cn', '大模型推理'],
  ['sfm_inferenceOmni_public_cn', '千问全模态模型'],
  ['sfm_inferenceQwenAudio_public_cn', '千问语音模型'],
  ['sfm_inferenceFunAudio_public_cn', '百聆语音模型'],
  ['sfm_inferenceWan_public_cn', '万相模型'],
  ['sfm_inferenceDomain_public_cn', '垂类模型'],
  ['sfm_inferenceVector_public_cn', '向量排序模型'],
  ['sfm_inferenceThirdParty_public_cn', '第三方模型'],
  ['sfm_inferenceHH_public_cn', 'Happy系列'],
]);

/** Accepted historical filter inputs only; never use these aliases to override API names. */
export const BILLING_PAYG_SERVICE_LEGACY_ALIASES = [
  ['agent_automodel_public_cn', 'AutoModel'],
  ['agent_automodel_public_cn', 'Agent Model Service'],
  ['agent_managedagent_public_cn', 'Agent运行时'],
  ['sfm_tokenplanextrausage_public_cn', 'Token Plan 按量付费'],
] as const;

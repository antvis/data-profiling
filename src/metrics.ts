/** Table-scoped metrics. */
export const ROW_COUNT = 'row_count';
export const COLUMN_COUNT = 'column_count';

export const MISSING_CELL_COUNT = 'missing_cell_count';
export const MISSING_CELL_RATE = 'missing_cell_rate';
export const COLUMNS_WITH_MISSING_COUNT = 'columns_with_missing_count';
export const ALL_MISSING_COLUMN_COUNT = 'all_missing_column_count';

export const COLUMN_TYPE_COUNTS = 'column_type_counts';

export const DUPLICATE_GROUP_COUNT = 'duplicate_group_count';
export const DUPLICATE_GROUP_RATE = 'duplicate_group_rate';
export const DUPLICATE_GROUP_ROW_COUNT = 'duplicate_group_row_count';

export const TABLE_MEMORY_BYTES = 'table_memory_bytes';
export const MEAN_ROW_MEMORY_BYTES = 'mean_row_memory_bytes';

export const TIME_SERIES_COUNT = 'time_series_count';
export const TIME_INDEX_OBSERVATION_COUNT = 'time_index_observation_count';
export const TIME_INDEX_START = 'time_index_start';
export const TIME_INDEX_END = 'time_index_end';
export const MEAN_TIME_INDEX_STEP = 'mean_time_index_step';

/** Column-scoped metrics. */
export const MISSING_COUNT = 'missing_count';
export const NULL_COUNT = 'null_count';
export const OBSERVATION_COUNT = 'observation_count';
export const PRESENT_COUNT = 'present_count';
export const MISSING_RATE = 'missing_rate';

export const DISTINCT_COUNT = 'distinct_count';
export const DUPLICATE_COUNT = 'duplicate_count';
export const DISTINCT_RATE = 'distinct_rate';
export const IS_UNIQUE = 'is_unique';
export const SINGLETON_COUNT = 'singleton_count';
export const SINGLETON_RATE = 'singleton_rate';

export const TOP_VALUES = 'top_values';
export const VALUE_COUNTS = 'value_counts';
export const VALUE_COUNTS_BY_VALUE = 'value_counts_by_value';
export const BOOLEAN_MODE = 'boolean_mode';
export const BOOLEAN_MODE_COUNT = 'boolean_mode_count';
export const CATEGORY_IMBALANCE_SCORE = 'category_imbalance_score';

export const MIN = 'min';
export const MAX = 'max';

export const MIN_LENGTH = 'min_length';
export const MAX_LENGTH = 'max_length';
export const MEAN_LENGTH = 'mean_length';
export const MEDIAN_LENGTH = 'median_length';
export const LENGTH_COUNTS = 'length_counts';
export const LENGTH_HISTOGRAM = 'length_histogram';

export const MEAN = 'mean';
export const SUM = 'sum';
export const STDDEV = 'stddev';
export const MEDIAN = 'median';
export const VARIANCE_SAMP = 'variance_samp';
export const STDDEV_SAMP = 'stddev_samp';
export const CV = 'cv';
export const SKEWNESS = 'skewness';
export const EXCESS_KURTOSIS = 'excess_kurtosis';
export const RANGE = 'range';
export const IQR = 'iqr';
export const MAD = 'mad';

export const PROFILING_TYPE = 'profiling_type';
export const DECLARED_TYPE = 'declared_type';
export const IS_GROUPABLE = 'is_groupable';
export const IS_ORDERABLE = 'is_orderable';

export const NEGATIVE_COUNT = 'negative_count';
export const NEGATIVE_RATE = 'negative_rate';
export const ZERO_COUNT = 'zero_count';
export const ZERO_RATE = 'zero_rate';
export const INFINITY_COUNT = 'infinity_count';
export const INFINITY_RATE = 'infinity_rate';

export const MIN_TIMESTAMP = 'min_timestamp';
export const MAX_TIMESTAMP = 'max_timestamp';
export const TIME_SPAN = 'time_span';
export const DATETIME_HISTOGRAM = 'datetime_histogram';
export const INVALID_DATE_DISTINCT_COUNT = 'invalid_date_distinct_count';
export const INVALID_DATE_COUNT = 'invalid_date_count';
export const INVALID_DATE_RATE = 'invalid_date_rate';

export const QUANTILES = 'quantiles';
export const NUMERIC_HISTOGRAM = 'numeric_histogram';

export const CHI_SQUARED_STATISTIC = 'chi_squared_statistic';
export const CHI_SQUARED_P_VALUE = 'chi_squared_p_value';

export const CHARACTER_COUNT = 'character_count';
export const DISTINCT_CHARACTER_COUNT = 'distinct_character_count';
export const CHARACTER_COUNTS = 'character_counts';
export const UNICODE_CATEGORY_DISTINCT_COUNT = 'unicode_category_distinct_count';
export const UNICODE_CATEGORY_FREQUENCIES = 'unicode_category_frequencies';
export const UNICODE_CATEGORY_CHARACTER_COUNTS = 'unicode_category_character_counts';
export const UNICODE_BLOCK_DISTINCT_COUNT = 'unicode_block_distinct_count';
export const UNICODE_BLOCK_FREQUENCIES = 'unicode_block_frequencies';
export const UNICODE_BLOCK_CHARACTER_COUNTS = 'unicode_block_character_counts';
export const UNICODE_SCRIPT_DISTINCT_COUNT = 'unicode_script_distinct_count';
export const UNICODE_SCRIPT_FREQUENCIES = 'unicode_script_frequencies';
export const UNICODE_SCRIPT_CHARACTER_COUNTS = 'unicode_script_character_counts';
export const WORD_COUNTS = 'word_counts';

export const URL_SCHEME_COUNTS = 'url_scheme_counts';
export const URL_NETLOC_COUNTS = 'url_netloc_counts';
export const URL_PATH_COUNTS = 'url_path_counts';
export const URL_QUERY_COUNTS = 'url_query_counts';
export const URL_FRAGMENT_COUNTS = 'url_fragment_counts';

export const PATH_COMMON_PREFIX = 'path_common_prefix';
export const PATH_STEM_COUNTS = 'path_stem_counts';
export const PATH_SUFFIX_COUNTS = 'path_suffix_counts';
export const PATH_BASENAME_COUNTS = 'path_basename_counts';
export const PATH_PARENT_COUNTS = 'path_parent_counts';
export const PATH_DRIVE_COUNTS = 'path_drive_counts';
export const PATH_STEM_DISTINCT_COUNT = 'path_stem_distinct_count';
export const PATH_SUFFIX_DISTINCT_COUNT = 'path_suffix_distinct_count';
export const PATH_BASENAME_DISTINCT_COUNT = 'path_basename_distinct_count';
export const PATH_PARENT_DISTINCT_COUNT = 'path_parent_distinct_count';
export const PATH_DRIVE_DISTINCT_COUNT = 'path_drive_distinct_count';

export const FILE_SIZE_BYTES = 'file_size_bytes';
export const FILE_SIZE_HISTOGRAM = 'file_size_histogram';
export const FILE_MODIFIED_TIME_COUNTS = 'file_modified_time_counts';
export const FILE_ACCESS_TIME_COUNTS = 'file_access_time_counts';
export const FILE_METADATA_CHANGE_TIME_COUNTS = 'file_metadata_change_time_counts';

export const TRUNCATED_IMAGE_COUNT = 'truncated_image_count';
export const IMAGE_DIMENSION_COUNTS = 'image_dimension_counts';
export const MIN_IMAGE_WIDTH = 'min_image_width';
export const MAX_IMAGE_WIDTH = 'max_image_width';
export const MEAN_IMAGE_WIDTH = 'mean_image_width';
export const MEDIAN_IMAGE_WIDTH = 'median_image_width';
export const MIN_IMAGE_HEIGHT = 'min_image_height';
export const MAX_IMAGE_HEIGHT = 'max_image_height';
export const MEAN_IMAGE_HEIGHT = 'mean_image_height';
export const MEDIAN_IMAGE_HEIGHT = 'median_image_height';
export const MIN_IMAGE_AREA = 'min_image_area';
export const MAX_IMAGE_AREA = 'max_image_area';
export const MEAN_IMAGE_AREA = 'mean_image_area';
export const MEDIAN_IMAGE_AREA = 'median_image_area';
export const EXIF_TAG_COUNTS = 'exif_tag_counts';
export const EXIF_VALUE_COUNTS = 'exif_value_counts';
export const DUPLICATE_IMAGE_HASH_COUNT = 'duplicate_image_hash_count';

export const IS_NONDECREASING = 'is_nondecreasing';
export const IS_NONINCREASING = 'is_nonincreasing';
export const IS_STRICTLY_INCREASING = 'is_strictly_increasing';
export const IS_STRICTLY_DECREASING = 'is_strictly_decreasing';

export const ADF_P_VALUE = 'adf_p_value';
export const IS_STATIONARY = 'is_stationary';

export const IS_SEASONAL = 'is_seasonal';
export const SEASONAL_PERIODS = 'seasonal_periods';

export const GAP_COUNT = 'gap_count';
export const GAP_ENDPOINTS = 'gap_endpoints';
export const MIN_GAP = 'min_gap';
export const MAX_GAP = 'max_gap';
export const MEAN_GAP = 'mean_gap';
export const STDDEV_GAP_SAMP = 'stddev_gap_samp';

export const ACF = 'acf';
export const PACF = 'pacf';

export const COLUMN_MEMORY_BYTES = 'column_memory_bytes';

/** Column-pair metrics. */
export const PEARSON_R = 'pearson_r';
export const SPEARMAN_RHO = 'spearman_rho';
export const KENDALL_TAU = 'kendall_tau';
export const CRAMERS_V = 'cramers_v';
export const PHI_K = 'phi_k';
export const AUTO_CORRELATION = 'auto_correlation';

/** Metrics organized by result scope and statistical family. */
export const dictionary = {
  table: {
    tableSize: {
      [ROW_COUNT]: {},
      [COLUMN_COUNT]: {},
    },
    missingness: {
      [MISSING_CELL_COUNT]: {},
      [MISSING_CELL_RATE]: {},
      [COLUMNS_WITH_MISSING_COUNT]: {},
      [ALL_MISSING_COLUMN_COUNT]: {},
    },
    columnTypes: {
      [COLUMN_TYPE_COUNTS]: {},
    },
    duplicateGroups: {
      [DUPLICATE_GROUP_COUNT]: {},
      [DUPLICATE_GROUP_RATE]: {},
      [DUPLICATE_GROUP_ROW_COUNT]: {},
    },
    memory: {
      [TABLE_MEMORY_BYTES]: {},
      [MEAN_ROW_MEMORY_BYTES]: {},
    },
    timeIndex: {
      [TIME_SERIES_COUNT]: {},
      [TIME_INDEX_OBSERVATION_COUNT]: {},
      [TIME_INDEX_START]: {},
      [TIME_INDEX_END]: {},
      [MEAN_TIME_INDEX_STEP]: {},
    },
  },
  column: {
    missingness: {
      [MISSING_COUNT]: {},
      [NULL_COUNT]: {},
      [OBSERVATION_COUNT]: {},
      [PRESENT_COUNT]: {},
      [MISSING_RATE]: {},
    },
    cardinality: {
      [DISTINCT_COUNT]: {},
      [DUPLICATE_COUNT]: {},
      [DISTINCT_RATE]: {},
      [IS_UNIQUE]: {},
      [SINGLETON_COUNT]: {},
      [SINGLETON_RATE]: {},
    },
    valueFrequency: {
      [TOP_VALUES]: {},
      [VALUE_COUNTS]: {},
      [VALUE_COUNTS_BY_VALUE]: {},
      [BOOLEAN_MODE]: {},
      [BOOLEAN_MODE_COUNT]: {},
      [CATEGORY_IMBALANCE_SCORE]: {},
    },
    bounds: {
      [MIN]: {},
      [MAX]: {},
    },
    textLength: {
      [MIN_LENGTH]: {},
      [MAX_LENGTH]: {},
      [MEAN_LENGTH]: {},
      [MEDIAN_LENGTH]: {},
      [LENGTH_COUNTS]: {},
      [LENGTH_HISTOGRAM]: {},
    },
    numericSummary: {
      [MEAN]: {},
      [SUM]: {},
      [STDDEV]: {},
      [MEDIAN]: {},
      [VARIANCE_SAMP]: {},
      [STDDEV_SAMP]: {},
      [CV]: {},
      [SKEWNESS]: {},
      [EXCESS_KURTOSIS]: {},
      [RANGE]: {},
      [IQR]: {},
      [MAD]: {},
    },
    columnTypes: {
      [PROFILING_TYPE]: {},
      [DECLARED_TYPE]: {},
      [IS_GROUPABLE]: {},
      [IS_ORDERABLE]: {},
    },
    numericSpecialValues: {
      [NEGATIVE_COUNT]: {},
      [NEGATIVE_RATE]: {},
      [ZERO_COUNT]: {},
      [ZERO_RATE]: {},
      [INFINITY_COUNT]: {},
      [INFINITY_RATE]: {},
    },
    dateTime: {
      [MIN_TIMESTAMP]: {},
      [MAX_TIMESTAMP]: {},
      [TIME_SPAN]: {},
      [DATETIME_HISTOGRAM]: {},
      [INVALID_DATE_DISTINCT_COUNT]: {},
      [INVALID_DATE_COUNT]: {},
      [INVALID_DATE_RATE]: {},
    },
    numericDistribution: {
      [QUANTILES]: {},
      [NUMERIC_HISTOGRAM]: {},
    },
    chiSquare: {
      [CHI_SQUARED_STATISTIC]: {},
      [CHI_SQUARED_P_VALUE]: {},
    },
    textContent: {
      [CHARACTER_COUNT]: {},
      [DISTINCT_CHARACTER_COUNT]: {},
      [CHARACTER_COUNTS]: {},
      [UNICODE_CATEGORY_DISTINCT_COUNT]: {},
      [UNICODE_CATEGORY_FREQUENCIES]: {},
      [UNICODE_CATEGORY_CHARACTER_COUNTS]: {},
      [UNICODE_BLOCK_DISTINCT_COUNT]: {},
      [UNICODE_BLOCK_FREQUENCIES]: {},
      [UNICODE_BLOCK_CHARACTER_COUNTS]: {},
      [UNICODE_SCRIPT_DISTINCT_COUNT]: {},
      [UNICODE_SCRIPT_FREQUENCIES]: {},
      [UNICODE_SCRIPT_CHARACTER_COUNTS]: {},
      [WORD_COUNTS]: {},
    },
    url: {
      [URL_SCHEME_COUNTS]: {},
      [URL_NETLOC_COUNTS]: {},
      [URL_PATH_COUNTS]: {},
      [URL_QUERY_COUNTS]: {},
      [URL_FRAGMENT_COUNTS]: {},
    },
    path: {
      [PATH_COMMON_PREFIX]: {},
      [PATH_STEM_COUNTS]: {},
      [PATH_SUFFIX_COUNTS]: {},
      [PATH_BASENAME_COUNTS]: {},
      [PATH_PARENT_COUNTS]: {},
      [PATH_DRIVE_COUNTS]: {},
      [PATH_STEM_DISTINCT_COUNT]: {},
      [PATH_SUFFIX_DISTINCT_COUNT]: {},
      [PATH_BASENAME_DISTINCT_COUNT]: {},
      [PATH_PARENT_DISTINCT_COUNT]: {},
      [PATH_DRIVE_DISTINCT_COUNT]: {},
    },
    file: {
      [FILE_SIZE_BYTES]: {},
      [FILE_SIZE_HISTOGRAM]: {},
      [FILE_MODIFIED_TIME_COUNTS]: {},
      [FILE_ACCESS_TIME_COUNTS]: {},
      [FILE_METADATA_CHANGE_TIME_COUNTS]: {},
    },
    image: {
      [TRUNCATED_IMAGE_COUNT]: {},
      [IMAGE_DIMENSION_COUNTS]: {},
      [MIN_IMAGE_WIDTH]: {},
      [MAX_IMAGE_WIDTH]: {},
      [MEAN_IMAGE_WIDTH]: {},
      [MEDIAN_IMAGE_WIDTH]: {},
      [MIN_IMAGE_HEIGHT]: {},
      [MAX_IMAGE_HEIGHT]: {},
      [MEAN_IMAGE_HEIGHT]: {},
      [MEDIAN_IMAGE_HEIGHT]: {},
      [MIN_IMAGE_AREA]: {},
      [MAX_IMAGE_AREA]: {},
      [MEAN_IMAGE_AREA]: {},
      [MEDIAN_IMAGE_AREA]: {},
      [EXIF_TAG_COUNTS]: {},
      [EXIF_VALUE_COUNTS]: {},
      [DUPLICATE_IMAGE_HASH_COUNT]: {},
    },
    monotonicity: {
      [IS_NONDECREASING]: {},
      [IS_NONINCREASING]: {},
      [IS_STRICTLY_INCREASING]: {},
      [IS_STRICTLY_DECREASING]: {},
    },
    timeSeriesStationarity: {
      [ADF_P_VALUE]: {},
      [IS_STATIONARY]: {},
    },
    timeSeriesSeasonality: {
      [IS_SEASONAL]: {},
      [SEASONAL_PERIODS]: {},
    },
    timeSeriesGaps: {
      [GAP_COUNT]: {},
      [GAP_ENDPOINTS]: {},
      [MIN_GAP]: {},
      [MAX_GAP]: {},
      [MEAN_GAP]: {},
      [STDDEV_GAP_SAMP]: {},
    },
    timeSeriesAutocorrelation: {
      [ACF]: {},
      [PACF]: {},
    },
    memory: {
      [COLUMN_MEMORY_BYTES]: {},
    },
  },
  columnPair: {
    pairwiseAssociations: {
      [PEARSON_R]: {},
      [SPEARMAN_RHO]: {},
      [KENDALL_TAU]: {},
      [CRAMERS_V]: {},
      [PHI_K]: {},
      [AUTO_CORRELATION]: {},
    },
  },
} as const;

type Dictionary = typeof dictionary;
export type MetricId = {
  [Scope in keyof Dictionary]: {
    [Family in keyof Dictionary[Scope]]: keyof Dictionary[Scope][Family];
  }[keyof Dictionary[Scope]];
}[keyof Dictionary];

/** All statistical metrics in dictionary order. */
export const ALL_METRICS: readonly string[] = Object.values(dictionary).flatMap(
  (families) =>
    Object.values(families).flatMap((metrics) => Object.keys(metrics)),
);

/** Overview metrics matching AVA's default selection. */
export const BASIC_METRICS = Object.freeze([
  ROW_COUNT,
  NULL_COUNT,
  DISTINCT_COUNT,
  TOP_VALUES,
  MIN,
  MAX,
  MEAN,
] as const satisfies readonly MetricId[]);

/** Time-series metrics that require a time index. */
export const timeSeriesMetricIds: readonly string[] = [
  ...Object.keys(dictionary.column.timeSeriesStationarity),
  ...Object.keys(dictionary.column.timeSeriesSeasonality),
  ...Object.keys(dictionary.column.timeSeriesGaps),
  ...Object.keys(dictionary.column.timeSeriesAutocorrelation),
  ...Object.keys(dictionary.table.timeIndex),
];

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use std::collections::BTreeMap;
use uuid::Uuid;

use crate::shared::error::AppError;

pub const FOOD_SCHEMA_VERSION: i32 = 2;
pub const MCP_RECEIPT_SCHEMA_VERSION: i32 = 1;
pub const MAX_BRAND_CHARS: usize = 120;
pub const MAX_DUPLICATE_PERSONAL_FOOD_CANDIDATES: usize = 3;
pub const MAX_BATCH_DELETE_FOOD_LOG_IDS: usize = 30;
pub const MAX_LOG_MEAL_ITEMS: usize = 30;
pub const RECENT_DUPLICATE_MEAL_LOG_WINDOW_MS: i64 = 120_000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentDuplicateMealLog {
    pub existing_log_id: Uuid,
    pub food_id: Uuid,
    pub food_name: String,
    pub consumed_at: i64,
    pub canonical_quantity: f64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
#[allow(clippy::large_enum_variant)]
pub enum CreateMcpConsumptionOutcome {
    Logged(Consumption),
    AlreadyLogged(Consumption),
    RecentDuplicate(RecentDuplicateMealLog),
}

#[derive(Debug, Clone)]
#[allow(clippy::large_enum_variant)]
pub enum LogMealItemInput {
    Existing {
        food_id: Uuid,
        quantity: f64,
        portion_id: Option<String>,
        confirm_duplicate_of_log_id: Option<Uuid>,
    },
    New {
        name: String,
        details: FoodDetails,
        quantity: f64,
        portion_id: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogMealCommittedItem {
    pub item_index: usize,
    pub food_id: Uuid,
    pub log_id: Uuid,
    pub created_food: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogMealResult {
    pub operation_id: Uuid,
    pub consumed_at: i64,
    pub items: Vec<LogMealCommittedItem>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogMealOutcome {
    pub result: LogMealResult,
    pub committed_fresh: bool,
    pub created_any_food: bool,
}

#[derive(Debug)]
pub enum LogMealError {
    BadRequest {
        item_index: Option<usize>,
        message: String,
    },
    NotFound {
        item_index: usize,
        message: String,
    },
    Conflict {
        item_index: Option<usize>,
        message: String,
    },
    DuplicatePersonalFood {
        item_index: usize,
        duplicate: DuplicatePersonalFood,
    },
    IntraBatchDuplicatePersonalFood {
        item_index: usize,
        earlier_item_index: usize,
    },
    RecentDuplicateMealLog {
        item_index: usize,
        duplicate: RecentDuplicateMealLog,
    },
    Internal(String),
    Db(sqlx::Error),
}

impl From<sqlx::Error> for LogMealError {
    fn from(value: sqlx::Error) -> Self {
        Self::Db(value)
    }
}

impl LogMealError {
    fn from_app_error(error: AppError, item_index: Option<usize>) -> Self {
        match error {
            AppError::BadRequest(message) => Self::BadRequest {
                item_index,
                message,
            },
            AppError::NotFound(message) => match item_index {
                Some(idx) => Self::NotFound {
                    item_index: idx,
                    message,
                },
                None => Self::BadRequest {
                    item_index: None,
                    message,
                },
            },
            AppError::Conflict(message) => Self::Conflict {
                item_index,
                message,
            },
            AppError::Internal(message) => Self::Internal(message),
            AppError::Db(err) => Self::Db(err),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BatchDeleteFoodLogStatus {
    Deleted,
    AlreadyDeleted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDeleteFoodLogItem {
    pub log_id: Uuid,
    pub status: BatchDeleteFoodLogStatus,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDeleteFoodLogResult {
    pub results: Vec<BatchDeleteFoodLogItem>,
    pub deleted_count: usize,
    pub already_deleted_count: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatePersonalFoodCandidate {
    pub food_id: Uuid,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    pub canonical_unit: CanonicalUnit,
    pub nutrition_per100: NutritionValues,
    pub portions: Vec<PortionDefinition>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DuplicatePersonalFood {
    pub candidates: Vec<DuplicatePersonalFoodCandidate>,
    pub has_more_candidates: bool,
}

#[derive(Debug, Clone)]
pub enum CreatePersonalFoodOutcome {
    Created(FoodTemplate),
    AlreadyCreated(FoodTemplate),
    Duplicate(DuplicatePersonalFood),
}

#[derive(Debug, Clone, Default)]
pub struct PersonalFoodPatch {
    pub name: Option<String>,
    pub calories: Option<f64>,
    pub protein: Option<f64>,
    pub carbs: Option<f64>,
    pub fat: Option<f64>,
    pub fiber: Option<Option<f64>>,
    pub sodium_mg: Option<Option<f64>>,
    pub cholesterol_mg: Option<Option<f64>>,
    pub extended_nutrition: Option<BTreeMap<String, Option<f64>>>,
    pub portions: Option<Vec<PortionDefinition>>,
    pub chilean_seals: Option<Vec<String>>,
    pub brand: Option<Option<String>>,
    pub category: Option<Option<String>>,
    pub typical_time: Option<Option<String>>,
}

impl PersonalFoodPatch {
    pub fn is_empty(&self) -> bool {
        self.name.is_none()
            && self.calories.is_none()
            && self.protein.is_none()
            && self.carbs.is_none()
            && self.fat.is_none()
            && self.fiber.is_none()
            && self.sodium_mg.is_none()
            && self.cholesterol_mg.is_none()
            && self.extended_nutrition.is_none()
            && self.portions.is_none()
            && self.chilean_seals.is_none()
            && self.brand.is_none()
            && self.category.is_none()
            && self.typical_time.is_none()
    }
}

#[cfg(test)]
pub(crate) type AsyncTestHook = std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpToolKind {
    CreateFood,
    LogFood,
    LogMeal,
}

impl McpToolKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CreateFood => "create_food",
            Self::LogFood => "log_food",
            Self::LogMeal => "log_meal",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum LogFoodTimeIntent {
    Omitted,
    Explicit { date: String, time: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateFoodIntentV1 {
    name: String,
    details: FoodDetails,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateFoodBaselineV1 {
    name: String,
    details: FoodDetails,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    external_id: Option<String>,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LogFoodIntentV1 {
    food_id: Uuid,
    entered_quantity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    portion_id: Option<String>,
    time_intent: LogFoodTimeIntent,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    confirm_duplicate_of_log_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LogFoodBaselineV1 {
    name_snapshot: String,
    nutrition_snapshot: NutritionSnapshot,
    canonical_quantity: f64,
    entry_snapshot: MealLogEntry,
    consumed_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    external_id: Option<String>,
    updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
#[allow(clippy::large_enum_variant)]
enum LogMealIntentItemV1 {
    Existing {
        food_id: Uuid,
        quantity: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        portion_id: Option<String>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "confirmDuplicateOfLogId"
        )]
        confirm_duplicate_of_log_id: Option<Uuid>,
    },
    New {
        name: String,
        details: FoodDetails,
        quantity: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        portion_id: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LogMealIntentV1 {
    date: String,
    time: String,
    items: Vec<LogMealIntentItemV1>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LogMealReceiptResultV1 {
    consumed_at: i64,
    items: Vec<LogMealCommittedItem>,
}

#[derive(Debug, Clone, FromRow)]
struct McpMutationReceiptRow {
    schema_version: i32,
    request_intent: Value,
    target_state: Value,
}

type SantiagoNowResolver = Box<dyn FnOnce() -> Result<(String, String), AppError> + Send>;

fn canonical_f64(value: f64) -> f64 {
    if value == 0.0 { 0.0 } else { value }
}

fn canonical_nutrition_values(values: &NutritionValues) -> NutritionValues {
    NutritionValues {
        calories: canonical_f64(values.calories),
        protein: canonical_f64(values.protein),
        carbs: canonical_f64(values.carbs),
        fat: canonical_f64(values.fat),
        fiber: values.fiber.map(canonical_f64),
        sodium_mg: values.sodium_mg.map(canonical_f64),
        cholesterol_mg: values.cholesterol_mg.map(canonical_f64),
        extended_nutrition: values
            .extended_nutrition
            .iter()
            .map(|(key, value)| (key.clone(), canonical_f64(*value)))
            .collect(),
    }
}

fn canonical_food_details(details: &FoodDetails) -> FoodDetails {
    FoodDetails {
        schema_version: details.schema_version,
        canonical_unit: details.canonical_unit,
        nutrition_per100: canonical_nutrition_values(&details.nutrition_per100),
        portions: details
            .portions
            .iter()
            .map(|portion| PortionDefinition {
                id: portion.id.clone(),
                name: portion.name.clone(),
                portion_quantity: canonical_f64(portion.portion_quantity),
                canonical_quantity: canonical_f64(portion.canonical_quantity),
            })
            .collect(),
        chilean_seals: details.chilean_seals.clone(),
        brand: normalize_optional_brand(details.brand.clone()),
        category: details.category.clone(),
        typical_time: details.typical_time.clone(),
    }
}

fn canonical_nutrition_snapshot(snapshot: &NutritionSnapshot) -> NutritionSnapshot {
    NutritionSnapshot {
        schema_version: snapshot.schema_version,
        canonical_unit: snapshot.canonical_unit,
        nutrition_per100: canonical_nutrition_values(&snapshot.nutrition_per100),
        brand: normalize_optional_brand(snapshot.brand.clone()),
    }
}

fn canonical_meal_log_entry(entry: &MealLogEntry) -> MealLogEntry {
    MealLogEntry {
        entered_quantity: canonical_f64(entry.entered_quantity),
        portion_snapshot: entry
            .portion_snapshot
            .as_ref()
            .map(|portion| PortionSnapshot {
                portion_id: portion.portion_id.clone(),
                name: portion.name.clone(),
                portion_quantity: canonical_f64(portion.portion_quantity),
                canonical_quantity: canonical_f64(portion.canonical_quantity),
            }),
    }
}

impl CreateFoodIntentV1 {
    fn canonicalize(mut self) -> Self {
        self.details = canonical_food_details(&self.details);
        self
    }
}

impl CreateFoodBaselineV1 {
    fn canonicalize(mut self) -> Self {
        self.details = canonical_food_details(&self.details);
        self
    }
}

impl LogFoodIntentV1 {
    fn canonicalize(mut self) -> Self {
        self.entered_quantity = canonical_f64(self.entered_quantity);
        self
    }
}

impl LogFoodBaselineV1 {
    fn canonicalize(mut self) -> Self {
        self.nutrition_snapshot = canonical_nutrition_snapshot(&self.nutrition_snapshot);
        self.canonical_quantity = canonical_f64(self.canonical_quantity);
        self.entry_snapshot = canonical_meal_log_entry(&self.entry_snapshot);
        self
    }
}

impl LogMealIntentV1 {
    fn canonicalize(mut self) -> Self {
        self.items = self
            .items
            .into_iter()
            .map(|item| match item {
                LogMealIntentItemV1::Existing {
                    food_id,
                    quantity,
                    portion_id,
                    confirm_duplicate_of_log_id,
                } => LogMealIntentItemV1::Existing {
                    food_id,
                    quantity: canonical_f64(quantity),
                    portion_id,
                    confirm_duplicate_of_log_id,
                },
                LogMealIntentItemV1::New {
                    name,
                    details,
                    quantity,
                    portion_id,
                } => LogMealIntentItemV1::New {
                    name,
                    details: canonical_food_details(&details),
                    quantity: canonical_f64(quantity),
                    portion_id,
                },
            })
            .collect();
        self
    }
}

fn normalize_optional_brand(brand: Option<String>) -> Option<String> {
    brand.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        }
    })
}

pub(crate) fn deserialize_optional_brand<'de, D>(
    deserializer: D,
) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(normalize_optional_brand(Option::<String>::deserialize(
        deserializer,
    )?))
}

pub(crate) fn validate_optional_brand(brand: Option<&str>) -> Result<(), AppError> {
    if let Some(brand) = brand
        && brand.trim().chars().count() > MAX_BRAND_CHARS
    {
        return Err(AppError::BadRequest(format!(
            "brand must not exceed {MAX_BRAND_CHARS} characters"
        )));
    }
    Ok(())
}

pub const EXTENDED_NUTRIENT_KEYS: &[&str] = &[
    "alcoholG",
    "vitaminB12Mcg",
    "thiamineMg",
    "riboflavinMg",
    "niacinMg",
    "pantothenicAcidMg",
    "pyridoxineMg",
    "caffeineMg",
    "calciumMg",
    "cholineMg",
    "copperMg",
    "cysteineG",
    "monounsaturatedFatG",
    "polyunsaturatedFatG",
    "saturatedFatG",
    "transFatG",
    "folateMcg",
    "histidineG",
    "ironMg",
    "isoleucineG",
    "leucineG",
    "lysineG",
    "magnesiumMg",
    "manganeseMg",
    "methionineG",
    "omega3AlaG",
    "omega3DhaG",
    "omega3EpaG",
    "omega3G",
    "omega6G",
    "phenylalanineG",
    "phosphorusMg",
    "potassiumMg",
    "seleniumMcg",
    "starchG",
    "sugarsG",
    "addedSugarsG",
    "threonineG",
    "tryptophanG",
    "tyrosineG",
    "valineG",
    "vitaminAMcg",
    "vitaminCMg",
    "vitaminDMcg",
    "vitaminEMg",
    "vitaminKMcg",
    "waterG",
    "zincMg",
];

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CanonicalUnit {
    G,
    Ml,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NutritionValues {
    pub calories: f64,
    pub protein: f64,
    pub carbs: f64,
    pub fat: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fiber: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sodium_mg: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cholesterol_mg: Option<f64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extended_nutrition: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortionDefinition {
    pub id: String,
    pub name: String,
    pub portion_quantity: f64,
    pub canonical_quantity: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FoodDetails {
    pub schema_version: i32,
    pub canonical_unit: CanonicalUnit,
    pub nutrition_per100: NutritionValues,
    #[serde(default)]
    pub portions: Vec<PortionDefinition>,
    #[serde(default)]
    pub chilean_seals: Vec<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_optional_brand",
        skip_serializing_if = "Option::is_none"
    )]
    pub brand: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typical_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NutritionSnapshot {
    pub schema_version: i32,
    pub canonical_unit: CanonicalUnit,
    pub nutrition_per100: NutritionValues,
    #[serde(
        default,
        deserialize_with = "deserialize_optional_brand",
        skip_serializing_if = "Option::is_none"
    )]
    pub brand: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortionSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub portion_id: Option<String>,
    pub name: String,
    pub portion_quantity: f64,
    pub canonical_quantity: f64,
}

impl From<&PortionDefinition> for PortionSnapshot {
    fn from(value: &PortionDefinition) -> Self {
        Self {
            portion_id: Some(value.id.clone()),
            name: value.name.clone(),
            portion_quantity: value.portion_quantity,
            canonical_quantity: value.canonical_quantity,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MealLogEntry {
    pub entered_quantity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub portion_snapshot: Option<PortionSnapshot>,
}

impl PortionDefinition {
    fn validate(&self) -> Result<(), AppError> {
        if self.id.trim().is_empty() || self.id.chars().count() > 80 {
            return Err(AppError::BadRequest(
                "portion id must contain 1 to 80 characters".into(),
            ));
        }
        if self.name.trim().is_empty() || self.name.chars().count() > 120 {
            return Err(AppError::BadRequest(
                "portion name must contain 1 to 120 characters".into(),
            ));
        }
        validate_positive("portionQuantity", self.portion_quantity)?;
        validate_positive("canonicalQuantity", self.canonical_quantity)
    }
}

impl PortionSnapshot {
    fn validate(&self) -> Result<(), AppError> {
        if matches!(&self.portion_id, Some(id) if id.trim().is_empty() || id.chars().count() > 80) {
            return Err(AppError::BadRequest(
                "entry.portionSnapshot.portionId is invalid".into(),
            ));
        }
        if self.name.trim().is_empty() || self.name.chars().count() > 120 {
            return Err(AppError::BadRequest(
                "entry.portionSnapshot.name is invalid".into(),
            ));
        }
        validate_positive(
            "entry.portionSnapshot.portionQuantity",
            self.portion_quantity,
        )?;
        validate_positive(
            "entry.portionSnapshot.canonicalQuantity",
            self.canonical_quantity,
        )
    }
}

impl MealLogEntry {
    pub fn validate(&self, canonical_quantity: f64) -> Result<(), AppError> {
        validate_positive("entry.enteredQuantity", self.entered_quantity)?;
        validate_positive("canonicalQuantity", canonical_quantity)?;
        let expected = match &self.portion_snapshot {
            Some(portion) => {
                portion.validate()?;
                self.entered_quantity / portion.portion_quantity * portion.canonical_quantity
            }
            None => self.entered_quantity,
        };
        let tolerance = 1e-8_f64.max(expected.abs() * 1e-8);
        if (expected - canonical_quantity).abs() > tolerance {
            return Err(AppError::BadRequest(
                "entry conversion does not match canonicalQuantity".into(),
            ));
        }
        Ok(())
    }
}

impl FoodDetails {
    pub fn normalize(&mut self) {
        self.brand = normalize_optional_brand(self.brand.take());
    }

    pub fn validate(&self) -> Result<(), AppError> {
        if self.schema_version != FOOD_SCHEMA_VERSION {
            return Err(AppError::BadRequest(
                "Unsupported food schema version".into(),
            ));
        }
        self.nutrition_per100.validate()?;
        validate_optional_brand(self.brand.as_deref())?;
        let mut ids = std::collections::HashSet::new();
        for portion in &self.portions {
            portion.validate()?;
            if !ids.insert(portion.id.as_str()) {
                return Err(AppError::BadRequest("portion ids must be unique".into()));
            }
        }
        if let Some(time) = &self.typical_time {
            chrono::NaiveTime::parse_from_str(time, "%H:%M")
                .map_err(|_| AppError::BadRequest("typicalTime must use HH:MM".into()))?;
        }
        Ok(())
    }

    pub fn snapshot(&self) -> NutritionSnapshot {
        NutritionSnapshot {
            schema_version: self.schema_version,
            canonical_unit: self.canonical_unit,
            nutrition_per100: self.nutrition_per100.clone(),
            brand: normalize_optional_brand(self.brand.clone()),
        }
    }

    pub fn entry_for(
        &self,
        quantity: f64,
        portion_id: Option<&str>,
    ) -> Result<(f64, MealLogEntry), AppError> {
        validate_positive("quantity", quantity)?;
        if let Some(portion_id) = portion_id {
            let portion = self
                .portions
                .iter()
                .find(|portion| portion.id == portion_id)
                .ok_or_else(|| AppError::BadRequest("Unknown portionId for this food".into()))?;
            let canonical_quantity =
                quantity / portion.portion_quantity * portion.canonical_quantity;
            let entry = MealLogEntry {
                entered_quantity: quantity,
                portion_snapshot: Some(portion.into()),
            };
            entry.validate(canonical_quantity)?;
            Ok((canonical_quantity, entry))
        } else {
            let entry = MealLogEntry {
                entered_quantity: quantity,
                portion_snapshot: None,
            };
            entry.validate(quantity)?;
            Ok((quantity, entry))
        }
    }
}

impl NutritionSnapshot {
    pub fn validate(&self) -> Result<(), AppError> {
        if self.schema_version != FOOD_SCHEMA_VERSION {
            return Err(AppError::BadRequest(
                "Unsupported nutrition snapshot schema version".into(),
            ));
        }
        validate_optional_brand(self.brand.as_deref())?;
        self.nutrition_per100.validate()
    }
}

impl NutritionValues {
    pub(crate) fn validate(&self) -> Result<(), AppError> {
        let required = [
            ("calories", self.calories),
            ("protein", self.protein),
            ("carbs", self.carbs),
            ("fat", self.fat),
        ];
        for (name, value) in required {
            if !value.is_finite() || value < 0.0 {
                return Err(AppError::BadRequest(format!(
                    "{name} must be a finite non-negative number"
                )));
            }
        }
        for (name, value) in [
            ("fiber", self.fiber),
            ("sodiumMg", self.sodium_mg),
            ("cholesterolMg", self.cholesterol_mg),
        ] {
            if matches!(value, Some(value) if !value.is_finite() || value < 0.0) {
                return Err(AppError::BadRequest(format!(
                    "{name} must be a finite non-negative number"
                )));
            }
        }
        for (name, value) in &self.extended_nutrition {
            if !EXTENDED_NUTRIENT_KEYS.contains(&name.as_str()) {
                return Err(AppError::BadRequest(format!(
                    "Unknown extended nutrient: {name}"
                )));
            }
            if !value.is_finite() || *value < 0.0 {
                return Err(AppError::BadRequest(format!(
                    "extendedNutrition.{name} must be a finite non-negative number"
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct UserPreferencesRow {
    pub id: i32,
    pub preferences: Value,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct MealTemplateRow {
    pub id: Uuid,
    pub user_id: Option<i32>,
    pub is_official: bool,
    pub name: String,
    pub details: Value,
    pub source_provider: Option<String>,
    pub external_id: Option<String>,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct MealLogRow {
    pub id: Uuid,
    pub user_id: i32,
    pub template_id: Option<Uuid>,
    pub name_snapshot: String,
    pub nutrition_snapshot: Value,
    pub source_provider: Option<String>,
    pub external_id: Option<String>,
    pub canonical_quantity: f64,
    pub entry_snapshot: Value,
    pub consumed_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct MealLogCopyIntent {
    pub source_id: Uuid,
    pub source_updated_at: i64,
    pub name_snapshot: String,
    pub nutrition_snapshot: NutritionSnapshot,
}

#[derive(Debug, Clone)]
pub struct MealTemplateMutation {
    pub id: Uuid,
    pub name: String,
    pub details: Value,
    pub source_provider: Option<String>,
    pub external_id: Option<String>,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct MealLogMutation {
    pub id: Uuid,
    pub template_id: Option<Uuid>,
    pub canonical_quantity: f64,
    pub entry: MealLogEntry,
    pub consumed_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub copy_source: Option<MealLogCopyIntent>,
}

#[derive(Debug, Clone, FromRow, PartialEq, Eq)]
pub struct WeightLogRow {
    pub user_id: i32,
    pub measured_on: NaiveDate,
    pub weight_grams: i32,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WeightUpsertStatus {
    Created,
    Updated,
    Unchanged,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoodTemplate {
    pub id: Uuid,
    pub name: String,
    pub is_official: bool,
    pub details: FoodDetails,
    pub updated_at: i64,
}

pub struct FoodSearchResult {
    pub foods: Vec<FoodTemplate>,
    pub has_more: bool,
}

const FOOD_NAME_ALIASES: &[&[&str]] = &[
    &["pollo", "pollos", "chicken", "chickens"],
    &["papa", "papas", "patata", "patatas", "potato", "potatoes"],
    &[
        "palta",
        "paltas",
        "aguacate",
        "aguacates",
        "avocado",
        "avocados",
    ],
    // Proteins & seafood
    &["huevo", "huevos", "egg", "eggs"],
    &["vacuno", "carne de vacuno", "res", "carne de res", "beef"],
    &["cerdo", "chancho", "pork"],
    &["pavo", "pavos", "turkey", "turkeys"],
    &["cordero", "lamb"],
    &["jamon", "ham"],
    &["tocino", "panceta", "bacon"],
    &["atun", "tuna"],
    &["salmon", "salmones", "salmons"],
    &["sardina", "sardinas", "sardine", "sardines"],
    &["bacalao", "cod"],
    &[
        "camaron",
        "camarones",
        "gamba",
        "gambas",
        "shrimp",
        "shrimps",
        "prawn",
        "prawns",
    ],
    // Vegetables & legumes
    &["zanahoria", "zanahorias", "carrot", "carrots"],
    &["choclo", "choclos", "maiz", "elote", "elotes", "corn"],
    &[
        "zapallo",
        "zapallos",
        "calabaza",
        "calabazas",
        "pumpkin",
        "pumpkins",
    ],
    &[
        "zapallo italiano",
        "zapallos italianos",
        "calabacin",
        "calabacines",
        "zucchini",
        "zucchinis",
    ],
    &[
        "betarraga",
        "betarragas",
        "remolacha",
        "remolachas",
        "beet",
        "beets",
        "beetroot",
    ],
    &["poroto", "porotos", "frijol", "frijoles", "bean", "beans"],
    &[
        "poroto verde",
        "porotos verdes",
        "ejote",
        "ejotes",
        "judia verde",
        "judias verdes",
        "green bean",
        "green beans",
    ],
    &[
        "arveja",
        "arvejas",
        "guisante",
        "guisantes",
        "chicharo",
        "chicharos",
        "pea",
        "peas",
    ],
    &["lenteja", "lentejas", "lentil", "lentils"],
    &["garbanzo", "garbanzos", "chickpea", "chickpeas"],
    &[
        "tomate",
        "tomates",
        "jitomate",
        "jitomates",
        "tomato",
        "tomatoes",
    ],
    &["cebolla", "cebollas", "onion", "onions"],
    &["ajo", "ajos", "garlic"],
    &["lechuga", "lechugas", "lettuce"],
    &["espinaca", "espinacas", "spinach"],
    &["brocoli", "brocolis", "broccoli"],
    &["coliflor", "coliflores", "cauliflower"],
    &["repollo", "repollos", "col", "cabbage"],
    &["pepino", "pepinos", "cucumber", "cucumbers"],
    &[
        "pimenton",
        "pimentones",
        "pimiento",
        "pimientos",
        "morron",
        "morrones",
        "bell pepper",
        "bell peppers",
    ],
    &[
        "champinon",
        "champinones",
        "hongo",
        "hongos",
        "seta",
        "setas",
        "mushroom",
        "mushrooms",
    ],
    &["esparrago", "esparragos", "asparagus"],
    &["apio", "celery"],
    &[
        "rabano",
        "rabanos",
        "rabanito",
        "rabanitos",
        "radish",
        "radishes",
    ],
    &[
        "camote",
        "camotes",
        "batata",
        "batatas",
        "boniato",
        "boniatos",
        "sweet potato",
        "sweet potatoes",
    ],
    // Fruits
    &[
        "frutilla",
        "frutillas",
        "fresa",
        "fresas",
        "strawberry",
        "strawberries",
    ],
    &[
        "platano", "platanos", "banana", "bananas", "banano", "bananos",
    ],
    &["manzana", "manzanas", "apple", "apples"],
    &["naranja", "naranjas", "orange", "oranges"],
    &["limon", "limones", "lemon", "lemons", "lime", "limes"],
    &["pera", "peras", "pear", "pears"],
    &[
        "durazno",
        "duraznos",
        "melocoton",
        "melocotones",
        "peach",
        "peaches",
    ],
    &[
        "damasco",
        "damascos",
        "albaricoque",
        "albaricoques",
        "apricot",
        "apricots",
    ],
    &["uva", "uvas", "grape", "grapes"],
    &["sandia", "sandias", "watermelon", "watermelons"],
    &[
        "pina",
        "pinas",
        "anana",
        "ananas",
        "pineapple",
        "pineapples",
    ],
    &["arandano", "arandanos", "blueberry", "blueberries"],
    &["frambuesa", "frambuesas", "raspberry", "raspberries"],
    &["cereza", "cerezas", "cherry", "cherries"],
    &["mango", "mangos", "mangoes"],
    &["papaya", "papayas"],
    // Dairy, grains, nuts & seeds
    &["leche", "milk"],
    &["queso", "quesos", "cheese", "cheeses"],
    &["mantequilla", "manteca", "butter"],
    &["yogur", "yogurt", "yogures", "yogurts", "yoghurt"],
    &["arroz", "rice"],
    &["avena", "oat", "oats", "oatmeal"],
    &["pan", "panes", "bread", "breads"],
    &["trigo", "wheat"],
    &["cebada", "barley"],
    &["centeno", "rye"],
    &[
        "fideo",
        "fideos",
        "tallarin",
        "tallarines",
        "pasta",
        "noodle",
        "noodles",
    ],
    &[
        "mani",
        "cacahuate",
        "cacahuates",
        "cacahuete",
        "cacahuetes",
        "peanut",
        "peanuts",
    ],
    &["almendra", "almendras", "almond", "almonds"],
    &["nuez", "nueces", "walnut", "walnuts"],
    // Beverages, pantry, oils & condiments
    &["cafe", "cafes", "coffee", "coffees"],
    &["te negro", "black tea"],
    &["te verde", "green tea"],
    &["aceite de oliva", "olive oil"],
    &["miel", "honey"],
    &["azucar", "sugar", "sugars"],
];

const FOOD_SEARCH_SQL: &str = r#"
    SELECT id, user_id, is_official, name, details, source_provider, external_id,
           updated_at, deleted_at
    FROM meal_templates
    WHERE deleted_at IS NULL
      AND (user_id = $1 OR is_official = TRUE)
      AND (
            fold_food_search(name) LIKE $2 ESCAPE '\'
         OR fold_food_search(COALESCE(details->>'brand', '')) LIKE $2 ESCAPE '\'
         OR fold_food_search(name) ~ $6
      )
      AND (
            $3 = 'all'
         OR ($3 = 'personal' AND user_id = $1 AND is_official = FALSE)
         OR ($3 = 'official' AND is_official = TRUE)
      )
    ORDER BY CASE
                 WHEN fold_food_search(name) = $4 THEN 0
                 WHEN fold_food_search(COALESCE(details->>'brand', '')) = $4 THEN 1
                 ELSE 2
             END,
             is_official DESC,
             name ASC,
             id ASC
    LIMIT $5
"#;

struct FoodSearchQuery {
    folded: String,
    pattern: String,
    alias_pattern: Option<String>,
}

impl FoodSearchQuery {
    async fn new(pool: &PgPool, query: &str) -> Result<Self, sqlx::Error> {
        let folded: String = sqlx::query_scalar("SELECT fold_food_search($1)")
            .bind(query.trim())
            .fetch_one(pool)
            .await?;
        let escaped = folded
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let alias_pattern = FOOD_NAME_ALIASES
            .iter()
            .find(|group| group.contains(&folded.as_str()))
            .map(|group| format!("(^|[^[:alnum:]])({})([^[:alnum:]]|$)", group.join("|")));
        Ok(Self {
            folded,
            pattern: format!("%{escaped}%"),
            alias_pattern,
        })
    }

    fn bind<'a>(
        &'a self,
        user_id: i32,
        source: &'a str,
        limit: i64,
    ) -> sqlx::query::QueryAs<'a, Postgres, MealTemplateRow, sqlx::postgres::PgArguments> {
        sqlx::query_as(FOOD_SEARCH_SQL)
            .bind(user_id)
            .bind(&self.pattern)
            .bind(source)
            .bind(&self.folded)
            .bind(limit + 1)
            .bind(&self.alias_pattern)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Consumption {
    pub id: Uuid,
    pub template_id: Option<Uuid>,
    pub name: String,
    pub snapshot: NutritionSnapshot,
    pub canonical_quantity: f64,
    pub entry: MealLogEntry,
    pub consumed_at: i64,
    pub updated_at: i64,
}

impl Consumption {
    pub fn scaled_nutrition(&self) -> NutritionValues {
        let factor = self.canonical_quantity / 100.0;
        let nutrition = &self.snapshot.nutrition_per100;
        NutritionValues {
            calories: nutrition.calories * factor,
            protein: nutrition.protein * factor,
            carbs: nutrition.carbs * factor,
            fat: nutrition.fat * factor,
            fiber: nutrition.fiber.map(|value| value * factor),
            sodium_mg: nutrition.sodium_mg.map(|value| value * factor),
            cholesterol_mg: nutrition.cholesterol_mg.map(|value| value * factor),
            extended_nutrition: nutrition
                .extended_nutrition
                .iter()
                .map(|(name, value)| (name.clone(), value * factor))
                .collect(),
        }
    }
}

#[derive(Clone)]
pub struct SyncDatasource {
    pub pool: PgPool,
}

impl SyncDatasource {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    // --- USER PREFERENCES ---
    pub async fn pull_user_preferences(
        &self,
        user_id: i32,
        checkpoint_updated_at: i64,
        limit: i64,
    ) -> Result<Vec<UserPreferencesRow>, sqlx::Error> {
        let rows = sqlx::query_as::<_, UserPreferencesRow>(
            r#"
            SELECT id, preferences, updated_at, deleted_at
            FROM user_preferences
            WHERE id = $1 AND updated_at > $2
            ORDER BY updated_at ASC
            LIMIT $3
            "#,
        )
        .bind(user_id)
        .bind(checkpoint_updated_at)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn push_user_preference(
        &self,
        user_id: i32,
        preferences: Value,
        updated_at: i64,
        deleted_at: Option<i64>,
    ) -> Result<Option<UserPreferencesRow>, sqlx::Error> {
        let existing = sqlx::query_as::<_, UserPreferencesRow>(
            "SELECT id, preferences, updated_at, deleted_at FROM user_preferences WHERE id = $1",
        )
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;

        if let Some(ref current) = existing
            && current.updated_at >= updated_at
        {
            return Ok(Some(current.clone()));
        }

        let _ = sqlx::query(
            r#"
            INSERT INTO user_preferences (id, preferences, updated_at, deleted_at)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (id) DO UPDATE SET
                preferences = EXCLUDED.preferences,
                updated_at = EXCLUDED.updated_at,
                deleted_at = EXCLUDED.deleted_at
            "#,
        )
        .bind(user_id)
        .bind(preferences)
        .bind(updated_at)
        .bind(deleted_at)
        .execute(&self.pool)
        .await?;

        Ok(None)
    }

    pub async fn weight_tracking_enabled(&self, user_id: i32) -> Result<bool, sqlx::Error> {
        let preferences = sqlx::query_scalar::<_, Value>(
            "SELECT preferences FROM user_preferences WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(preferences
            .as_ref()
            .and_then(|value| value.get("weightTrackingEnabled"))
            .and_then(Value::as_bool)
            .unwrap_or(true))
    }

    // --- MEAL TEMPLATES ---
    pub async fn get_official_templates(&self) -> Result<Vec<MealTemplateRow>, sqlx::Error> {
        let rows = sqlx::query_as::<_, MealTemplateRow>(
            r#"
            SELECT id, user_id, is_official, name, details, source_provider, external_id,
                   updated_at, deleted_at
            FROM meal_templates
            WHERE is_official = TRUE AND deleted_at IS NULL
            ORDER BY name ASC
            "#,
        )
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn pull_meal_templates(
        &self,
        user_id: i32,
        checkpoint_updated_at: i64,
        checkpoint_id: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<MealTemplateRow>, sqlx::Error> {
        let rows = sqlx::query_as::<_, MealTemplateRow>(
            r#"
            SELECT id, user_id, is_official, name, details, source_provider, external_id,
                   updated_at, deleted_at
            FROM meal_templates
            WHERE (user_id = $1 OR is_official = TRUE)
              AND (updated_at > $2 OR (updated_at = $2 AND id > COALESCE($3, '00000000-0000-0000-0000-000000000000'::uuid)))
            ORDER BY updated_at ASC, id ASC
            LIMIT $4
            "#,
        )
        .bind(user_id)
        .bind(checkpoint_updated_at)
        .bind(checkpoint_id)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows)
    }

    pub async fn push_meal_template(
        &self,
        user_id: i32,
        mutation: MealTemplateMutation,
    ) -> Result<Option<MealTemplateRow>, AppError> {
        let MealTemplateMutation {
            id,
            name,
            details,
            source_provider,
            external_id,
            updated_at,
            deleted_at,
        } = mutation;
        let existing = sqlx::query_as::<_, MealTemplateRow>(
            "SELECT id, user_id, is_official, name, details, source_provider, external_id, updated_at, deleted_at FROM meal_templates WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;

        if let Some(ref current) = existing {
            // Protection: Reject mutations on Official Templates
            if current.is_official {
                tracing::warn!("Blocked attempt to mutate official template id={}", id);
                return Ok(Some(current.clone()));
            }

            if current.user_id != Some(user_id) {
                return Err(AppError::Conflict(
                    "Template id is already owned by another user".into(),
                ));
            }

            if current.updated_at >= updated_at {
                return Ok(Some(current.clone()));
            }
        }

        // Older clients omit provenance. Preserve the value in the row being updated
        // because a concurrent write may have changed it since the earlier read.
        let _res = sqlx::query(
            r#"
            INSERT INTO meal_templates
                (id, user_id, is_official, name, details, source_provider, external_id,
                 updated_at, deleted_at)
            VALUES ($1, $2, FALSE, $3, $4, $5, $6, $7, $8)
            ON CONFLICT (id) DO UPDATE SET
                name = EXCLUDED.name,
                details = EXCLUDED.details,
                source_provider = COALESCE(EXCLUDED.source_provider, meal_templates.source_provider),
                external_id = COALESCE(EXCLUDED.external_id, meal_templates.external_id),
                updated_at = EXCLUDED.updated_at,
                deleted_at = EXCLUDED.deleted_at
            WHERE meal_templates.user_id = EXCLUDED.user_id
              AND meal_templates.is_official = FALSE
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(name)
        .bind(details)
        .bind(source_provider)
        .bind(external_id)
        .bind(updated_at)
        .bind(deleted_at)
        .execute(&self.pool)
        .await?;

        if _res.rows_affected() == 0 {
            return Err(AppError::Conflict(
                "Template id could not be written for this user".into(),
            ));
        }

        Ok(None)
    }

    // --- MEAL LOGS ---
    pub async fn pull_meal_logs(
        &self,
        user_id: i32,
        checkpoint_updated_at: i64,
        checkpoint_id: Option<Uuid>,
        limit: i64,
    ) -> Result<Vec<MealLogRow>, sqlx::Error> {
        sqlx::query_as::<_, MealLogRow>(
            r#"
            SELECT id, user_id, template_id, name_snapshot, nutrition_snapshot,
                   source_provider, external_id, canonical_quantity, entry_snapshot,
                   consumed_at, updated_at, deleted_at
            FROM meal_logs
            WHERE user_id = $1
              AND (updated_at > $2 OR (updated_at = $2 AND id > COALESCE($3, '00000000-0000-0000-0000-000000000000'::uuid)))
            ORDER BY updated_at ASC, id ASC
            LIMIT $4
            "#,
        )
        .bind(user_id)
        .bind(checkpoint_updated_at)
        .bind(checkpoint_id)
        .bind(limit)
        .fetch_all(&self.pool)
        .await
    }

    pub async fn push_meal_log(
        &self,
        user_id: i32,
        mutation: MealLogMutation,
    ) -> Result<Option<MealLogRow>, AppError> {
        mutation.entry.validate(mutation.canonical_quantity)?;
        let mut tx = self.pool.begin().await?;
        let existing = lock_owned_meal_log(&mut tx, user_id, mutation.id).await?;
        let entry_snapshot = serde_json::to_value(&mutation.entry)
            .map_err(|error| AppError::Internal(error.to_string()))?;
        if let Some(current) = existing {
            let result = apply_owned_meal_log_revision(
                &mut tx,
                user_id,
                &mutation,
                current,
                &entry_snapshot,
            )
            .await?;
            tx.commit().await?;
            return Ok(result);
        }

        let (template_id, name_snapshot, nutrition_snapshot) =
            if let Some(copy) = &mutation.copy_source {
                let unavailable =
                    || AppError::BadRequest("The copy source is no longer available".into());
                let source = sqlx::query_as::<_, MealLogRow>(
                    r#"
                    SELECT id, user_id, template_id, name_snapshot, nutrition_snapshot,
                           source_provider, external_id, canonical_quantity, entry_snapshot,
                           consumed_at, updated_at, deleted_at
                    FROM meal_logs
                    WHERE id = $1 AND user_id = $2
                    FOR SHARE
                    "#,
                )
                .bind(copy.source_id)
                .bind(user_id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(unavailable)?;

                if mutation.deleted_at.is_none() {
                    let canonical_snapshot: NutritionSnapshot =
                        serde_json::from_value(source.nutrition_snapshot.clone())
                            .map_err(|_| unavailable())?;
                    canonical_snapshot.validate().map_err(|_| unavailable())?;
                    if source.deleted_at.is_some()
                        || source.updated_at != copy.source_updated_at
                        || source.template_id != mutation.template_id
                        || source.name_snapshot.trim() != copy.name_snapshot.trim()
                        || canonical_snapshot != copy.nutrition_snapshot
                    {
                        return Err(unavailable());
                    }
                }

                // Preserve the stored JSON, including optional null/absence and
                // historical metadata; validation above does not reserialize it.
                (
                    source.template_id,
                    source.name_snapshot,
                    source.nutrition_snapshot,
                )
            } else {
                let template_id = mutation.template_id.ok_or_else(|| {
                    AppError::BadRequest("templateId is required for a new meal log".into())
                })?;
                let template = get_food_template_in_tx(&mut tx, user_id, template_id)
                    .await?
                    .ok_or_else(|| AppError::NotFound("Food not found".into()))?;
                let snapshot = serde_json::to_value(template.details.snapshot())
                    .map_err(|error| AppError::Internal(error.to_string()))?;
                (Some(template_id), template.name, snapshot)
            };
        let result = sqlx::query(
            r#"
            INSERT INTO meal_logs
                (id, user_id, template_id, name_snapshot, nutrition_snapshot,
                 canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ON CONFLICT (id) DO NOTHING
            "#,
        )
        .bind(mutation.id)
        .bind(user_id)
        .bind(template_id)
        .bind(name_snapshot)
        .bind(nutrition_snapshot)
        .bind(mutation.canonical_quantity)
        .bind(&entry_snapshot)
        .bind(mutation.consumed_at)
        .bind(mutation.updated_at)
        .bind(mutation.deleted_at)
        .execute(&mut *tx)
        .await?;

        if result.rows_affected() == 0 {
            // A missing-row FOR UPDATE cannot lock a future insert. Resolve a
            // concurrent winner through the same owned LWW path: a newer delete
            // or edit must not be discarded as a terminal copy rejection.
            let current = lock_owned_meal_log(&mut tx, user_id, mutation.id)
                .await?
                .ok_or_else(|| {
                    AppError::Conflict("Meal log id could not be written for this user".into())
                })?;
            let result = apply_owned_meal_log_revision(
                &mut tx,
                user_id,
                &mutation,
                current,
                &entry_snapshot,
            )
            .await?;
            tx.commit().await?;
            return Ok(result);
        }
        tx.commit().await?;
        Ok(None)
    }

    // --- WEIGHT LOGS ---

    pub async fn pull_weight_logs(
        &self,
        user_id: i32,
        checkpoint_updated_at: i64,
        checkpoint_date: Option<NaiveDate>,
        limit: i64,
    ) -> Result<Vec<WeightLogRow>, sqlx::Error> {
        sqlx::query_as::<_, WeightLogRow>(
            r#"
            SELECT user_id, measured_on, weight_grams, updated_at, deleted_at
            FROM weight_logs
            WHERE user_id = $1
              AND (
                    updated_at > $2
                 OR (updated_at = $2 AND measured_on > COALESCE($3, DATE '0001-01-01'))
              )
            ORDER BY updated_at ASC, measured_on ASC
            LIMIT $4
            "#,
        )
        .bind(user_id)
        .bind(checkpoint_updated_at)
        .bind(checkpoint_date)
        .bind(limit)
        .fetch_all(&self.pool)
        .await
    }

    pub async fn push_weight_log(
        &self,
        user_id: i32,
        measured_on: NaiveDate,
        weight_grams: i32,
        updated_at: i64,
        deleted_at: Option<i64>,
    ) -> Result<Option<WeightLogRow>, AppError> {
        validate_weight_grams(weight_grams)?;
        let mut tx = self.pool.begin().await?;
        let existing = sqlx::query_as::<_, WeightLogRow>(
            r#"
            SELECT user_id, measured_on, weight_grams, updated_at, deleted_at
            FROM weight_logs
            WHERE user_id = $1 AND measured_on = $2
            FOR UPDATE
            "#,
        )
        .bind(user_id)
        .bind(measured_on)
        .fetch_optional(&mut *tx)
        .await?;

        if let Some(ref current) = existing
            && current.updated_at >= updated_at
        {
            tx.commit().await?;
            return Ok(Some(current.clone()));
        }

        sqlx::query(
            r#"
            INSERT INTO weight_logs
                (user_id, measured_on, weight_grams, updated_at, deleted_at)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (user_id, measured_on) DO UPDATE SET
                weight_grams = EXCLUDED.weight_grams,
                updated_at = EXCLUDED.updated_at,
                deleted_at = EXCLUDED.deleted_at
            "#,
        )
        .bind(user_id)
        .bind(measured_on)
        .bind(weight_grams)
        .bind(updated_at)
        .bind(deleted_at)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(None)
    }

    pub async fn get_weight_history(
        &self,
        user_id: i32,
        start: Option<NaiveDate>,
        end: NaiveDate,
        limit: i64,
    ) -> Result<Vec<WeightLogRow>, AppError> {
        let mut rows = sqlx::query_as::<_, WeightLogRow>(
            r#"
            SELECT user_id, measured_on, weight_grams, updated_at, deleted_at
            FROM weight_logs
            WHERE user_id = $1
              AND deleted_at IS NULL
              AND measured_on <= $2
              AND ($3::date IS NULL OR measured_on >= $3)
            ORDER BY measured_on DESC
            LIMIT $4
            "#,
        )
        .bind(user_id)
        .bind(end)
        .bind(start)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.reverse();
        Ok(rows)
    }

    pub async fn set_weight(
        &self,
        user_id: i32,
        measured_on: NaiveDate,
        weight_grams: i32,
    ) -> Result<(WeightLogRow, WeightUpsertStatus), AppError> {
        validate_weight_grams(weight_grams)?;
        let mut tx = self.pool.begin().await?;
        let existing = sqlx::query_as::<_, WeightLogRow>(
            r#"
            SELECT user_id, measured_on, weight_grams, updated_at, deleted_at
            FROM weight_logs
            WHERE user_id = $1 AND measured_on = $2
            FOR UPDATE
            "#,
        )
        .bind(user_id)
        .bind(measured_on)
        .fetch_optional(&mut *tx)
        .await?;

        if let Some(current) = existing.as_ref()
            && current.deleted_at.is_none()
            && current.weight_grams == weight_grams
        {
            let current = current.clone();
            tx.commit().await?;
            return Ok((current, WeightUpsertStatus::Unchanged));
        }

        let status = if existing.is_some() {
            WeightUpsertStatus::Updated
        } else {
            WeightUpsertStatus::Created
        };
        let row = sqlx::query_as::<_, WeightLogRow>(
            r#"
            INSERT INTO weight_logs
                (user_id, measured_on, weight_grams, updated_at, deleted_at)
            VALUES (
                $1, $2, $3,
                floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                NULL
            )
            ON CONFLICT (user_id, measured_on) DO UPDATE SET
                weight_grams = EXCLUDED.weight_grams,
                updated_at = EXCLUDED.updated_at,
                deleted_at = NULL
            RETURNING user_id, measured_on, weight_grams, updated_at, deleted_at
            "#,
        )
        .bind(user_id)
        .bind(measured_on)
        .bind(weight_grams)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok((row, status))
    }

    pub async fn soft_delete_weight(
        &self,
        user_id: i32,
        measured_on: NaiveDate,
    ) -> Result<(WeightLogRow, bool), AppError> {
        let mut tx = self.pool.begin().await?;
        let current = sqlx::query_as::<_, WeightLogRow>(
            r#"
            SELECT user_id, measured_on, weight_grams, updated_at, deleted_at
            FROM weight_logs
            WHERE user_id = $1 AND measured_on = $2
            FOR UPDATE
            "#,
        )
        .bind(user_id)
        .bind(measured_on)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound("Weight measurement not found".into()))?;
        if current.deleted_at.is_some() {
            tx.commit().await?;
            return Ok((current, true));
        }
        let row = sqlx::query_as::<_, WeightLogRow>(
            r#"
            UPDATE weight_logs
            SET deleted_at = COALESCE(
                    deleted_at,
                    floor(extract(epoch from clock_timestamp()) * 1000)::bigint
                ),
                updated_at = CASE
                    WHEN deleted_at IS NULL
                    THEN floor(extract(epoch from clock_timestamp()) * 1000)::bigint
                    ELSE updated_at
                END
            WHERE user_id = $1 AND measured_on = $2
            RETURNING user_id, measured_on, weight_grams, updated_at, deleted_at
            "#,
        )
        .bind(user_id)
        .bind(measured_on)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok((row, false))
    }

    pub async fn search_food_templates(
        &self,
        user_id: i32,
        query: &str,
        source: &str,
        limit: i64,
    ) -> Result<FoodSearchResult, AppError> {
        let query = FoodSearchQuery::new(&self.pool, query).await?;
        if query.folded.is_empty() {
            return Ok(FoodSearchResult {
                foods: Vec::new(),
                has_more: false,
            });
        }

        let mut rows = query
            .bind(user_id, source, limit)
            .fetch_all(&self.pool)
            .await?;
        let has_more = rows.len() > limit as usize;
        if has_more {
            rows.pop();
        }
        let foods = rows
            .into_iter()
            .map(food_template_from_row)
            .collect::<Result<_, _>>()?;
        Ok(FoodSearchResult { foods, has_more })
    }

    #[allow(dead_code)]
    pub async fn create_personal_food(
        &self,
        user_id: i32,
        id: Uuid,
        name: &str,
        details: &FoodDetails,
    ) -> Result<CreatePersonalFoodOutcome, AppError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::BadRequest("name cannot be empty".into()));
        }
        let mut details = details.clone();
        details.normalize();
        details.validate()?;
        let details = canonical_food_details(&details);

        let mut tx = self.pool.begin().await?;
        lock_personal_food_create_key(&mut tx, user_id, name).await?;

        if let Some(duplicate) =
            find_duplicate_personal_foods_in_tx(&mut tx, user_id, name, id, &details).await?
        {
            return Ok(CreatePersonalFoodOutcome::Duplicate(duplicate));
        }

        let details_json = serde_json::to_value(&details)
            .map_err(|error| AppError::Internal(error.to_string()))?;
        let result = sqlx::query(
            r#"
            INSERT INTO meal_templates
                (id, user_id, is_official, name, details, updated_at, deleted_at)
            VALUES
                ($1, $2, FALSE, $3, $4,
                 floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                 NULL)
            ON CONFLICT (id) DO NOTHING
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(name)
        .bind(details_json)
        .execute(&mut *tx)
        .await?;

        let row = sqlx::query_as::<_, MealTemplateRow>(
            r#"
            SELECT id, user_id, is_official, name, details, source_provider, external_id,
                   updated_at, deleted_at
            FROM meal_templates
            WHERE id = $1
              AND deleted_at IS NULL
              AND (user_id = $2 OR is_official = TRUE)
            "#,
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?
        .map(food_template_from_row)
        .transpose()?
        .ok_or_else(|| AppError::Conflict("operationId is already in use".into()))?;
        tx.commit().await?;
        Ok(if result.rows_affected() == 1 {
            CreatePersonalFoodOutcome::Created(row)
        } else {
            CreatePersonalFoodOutcome::AlreadyCreated(row)
        })
    }

    pub async fn create_mcp_food(
        &self,
        user_id: i32,
        operation_id: Uuid,
        name: &str,
        details: &FoodDetails,
    ) -> Result<CreatePersonalFoodOutcome, AppError> {
        self.create_mcp_food_inner(
            user_id,
            operation_id,
            name,
            details,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            false,
        )
        .await
    }

    #[cfg(test)]
    pub(crate) async fn create_mcp_food_with_fault(
        &self,
        user_id: i32,
        operation_id: Uuid,
        name: &str,
        details: &FoodDetails,
        fail_before_commit: bool,
    ) -> Result<CreatePersonalFoodOutcome, AppError> {
        self.create_mcp_food_inner(
            user_id,
            operation_id,
            name,
            details,
            None,
            None,
            fail_before_commit,
        )
        .await
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn create_mcp_food_with_hooks(
        &self,
        user_id: i32,
        operation_id: Uuid,
        name: &str,
        details: &FoodDetails,
        before_name_lock: Option<AsyncTestHook>,
        after_name_lock: Option<AsyncTestHook>,
        fail_before_commit: bool,
    ) -> Result<CreatePersonalFoodOutcome, AppError> {
        self.create_mcp_food_inner(
            user_id,
            operation_id,
            name,
            details,
            before_name_lock,
            after_name_lock,
            fail_before_commit,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn create_mcp_food_inner(
        &self,
        user_id: i32,
        operation_id: Uuid,
        name: &str,
        details: &FoodDetails,
        #[cfg(test)] before_name_lock: Option<AsyncTestHook>,
        #[cfg(test)] after_name_lock: Option<AsyncTestHook>,
        fail_before_commit: bool,
    ) -> Result<CreatePersonalFoodOutcome, AppError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::BadRequest("name cannot be empty".into()));
        }
        let mut details = details.clone();
        details.normalize();
        details.validate()?;
        let details = canonical_food_details(&details);
        let intent = CreateFoodIntentV1 {
            name: name.to_owned(),
            details: details.clone(),
        };

        let mut tx = self.pool.begin().await?;
        // Lock ordering: always acquire mcp_receipt lock before personal_food_create
        // lock so concurrent transactions remain strictly acyclic and deadlock-free.
        lock_mcp_receipt_key(&mut tx, user_id, McpToolKind::CreateFood, operation_id).await?;

        if let Some(receipt) =
            get_mcp_receipt_in_tx(&mut tx, user_id, McpToolKind::CreateFood, operation_id).await?
        {
            if receipt.schema_version != MCP_RECEIPT_SCHEMA_VERSION {
                return Err(AppError::Internal(
                    "Unsupported MCP receipt schema version".into(),
                ));
            }
            let stored_intent: CreateFoodIntentV1 =
                serde_json::from_value::<CreateFoodIntentV1>(receipt.request_intent)
                    .map_err(|error| {
                        AppError::Internal(format!(
                            "Invalid MCP create_food receipt intent: {error}"
                        ))
                    })?
                    .canonicalize();
            if stored_intent != intent {
                return Err(AppError::Conflict(
                    "This operationId was already used for a different create_food request. Reuse the original arguments to replay that operation, or confirm and generate a new operationId for a different food.".into(),
                ));
            }
            let stored_baseline: CreateFoodBaselineV1 =
                serde_json::from_value::<CreateFoodBaselineV1>(receipt.target_state)
                    .map_err(|error| {
                        AppError::Internal(format!(
                            "Invalid MCP create_food receipt target state: {error}"
                        ))
                    })?
                    .canonicalize();
            let row = sqlx::query_as::<_, MealTemplateRow>(
                r#"
                SELECT id, user_id, is_official, name, details, source_provider, external_id,
                       updated_at, deleted_at
                FROM meal_templates
                WHERE id = $1 AND user_id = $2 AND is_official = FALSE
                "#,
            )
            .bind(operation_id)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
            let Some(row) = row else {
                return Err(AppError::Conflict(
                    "The food created by this operationId was deleted or modified. Inspect the current food catalog before making a new mutation with a new operationId.".into(),
                ));
            };
            if row.deleted_at.is_some() {
                return Err(AppError::Conflict(
                    "The food created by this operationId was deleted or modified. Inspect the current food catalog before making a new mutation with a new operationId.".into(),
                ));
            }
            let (food, current_baseline) = food_template_and_baseline_from_row(row)?;
            if current_baseline != stored_baseline {
                return Err(AppError::Conflict(
                    "The food created by this operationId was deleted or modified. Inspect the current food catalog before making a new mutation with a new operationId.".into(),
                ));
            }
            tx.commit().await?;
            return Ok(CreatePersonalFoodOutcome::AlreadyCreated(food));
        }

        #[cfg(test)]
        if let Some(hook) = before_name_lock {
            hook.await;
        }
        lock_personal_food_create_key(&mut tx, user_id, name).await?;
        #[cfg(test)]
        if let Some(hook) = after_name_lock {
            hook.await;
        }

        let operation_id_occupied: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM meal_templates WHERE id = $1)")
                .bind(operation_id)
                .fetch_one(&mut *tx)
                .await?;
        if operation_id_occupied {
            return Err(AppError::Conflict(
                "This operationId is already in use without a matching MCP receipt. Inspect current state and generate a new operationId for a new request.".into(),
            ));
        }

        if let Some(duplicate) =
            find_duplicate_personal_foods_in_tx(&mut tx, user_id, name, operation_id, &details)
                .await?
        {
            return Ok(CreatePersonalFoodOutcome::Duplicate(duplicate));
        }

        let details_json = serde_json::to_value(&details)
            .map_err(|error| AppError::Internal(error.to_string()))?;
        let inserted = sqlx::query_as::<_, MealTemplateRow>(
            r#"
            INSERT INTO meal_templates
                (id, user_id, is_official, name, details, updated_at, deleted_at)
            VALUES
                ($1, $2, FALSE, $3, $4,
                 floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                 NULL)
            ON CONFLICT (id) DO NOTHING
            RETURNING id, user_id, is_official, name, details, source_provider, external_id,
                      updated_at, deleted_at
            "#,
        )
        .bind(operation_id)
        .bind(user_id)
        .bind(name)
        .bind(details_json)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = inserted else {
            return Err(AppError::Conflict(
                "This operationId is already in use without a matching MCP receipt. Inspect current state and generate a new operationId for a new request.".into(),
            ));
        };
        let (food, baseline) = food_template_and_baseline_from_row(row)?;
        let request_intent_json =
            serde_json::to_value(&intent).map_err(|error| AppError::Internal(error.to_string()))?;
        let target_state_json = serde_json::to_value(&baseline)
            .map_err(|error| AppError::Internal(error.to_string()))?;
        insert_mcp_receipt_in_tx(
            &mut tx,
            user_id,
            McpToolKind::CreateFood,
            operation_id,
            &request_intent_json,
            &target_state_json,
            None,
        )
        .await?;

        if fail_before_commit {
            return Err(AppError::Internal(
                "Injected pre-commit failure for MCP receipt test".into(),
            ));
        }

        tx.commit().await?;
        Ok(CreatePersonalFoodOutcome::Created(food))
    }

    pub async fn update_personal_food(
        &self,
        user_id: i32,
        id: Uuid,
        patch: &PersonalFoodPatch,
    ) -> Result<FoodTemplate, AppError> {
        self.update_personal_food_inner(
            user_id,
            id,
            patch,
            #[cfg(test)]
            None,
        )
        .await
    }

    #[cfg(test)]
    pub(crate) async fn update_personal_food_with_hooks(
        &self,
        user_id: i32,
        id: Uuid,
        patch: &PersonalFoodPatch,
        after_name_lock: Option<AsyncTestHook>,
    ) -> Result<FoodTemplate, AppError> {
        self.update_personal_food_inner(user_id, id, patch, after_name_lock)
            .await
    }

    async fn update_personal_food_inner(
        &self,
        user_id: i32,
        id: Uuid,
        patch: &PersonalFoodPatch,
        #[cfg(test)] after_name_lock: Option<AsyncTestHook>,
    ) -> Result<FoodTemplate, AppError> {
        if patch.is_empty() {
            return Err(AppError::BadRequest(
                "At least one field must be provided".into(),
            ));
        }
        let trimmed_name = match &patch.name {
            Some(name) => {
                let trimmed = name.trim();
                if trimmed.is_empty() {
                    return Err(AppError::BadRequest("name cannot be empty".into()));
                }
                Some(trimmed.to_owned())
            }
            None => None,
        };

        let mut tx = self.pool.begin().await?;
        // Lock ordering: acquire personal_food_create name lock before meal_templates
        // row lock so concurrent create_food and update_food calls remain deadlock-free.
        if let Some(ref candidate_name) = trimmed_name {
            lock_personal_food_create_key(&mut tx, user_id, candidate_name).await?;
            #[cfg(test)]
            if let Some(hook) = after_name_lock {
                hook.await;
            }
        }

        let row = sqlx::query_as::<_, MealTemplateRow>(
            r#"
            SELECT id, user_id, is_official, name, details, source_provider, external_id,
                   updated_at, deleted_at
            FROM meal_templates
            WHERE id = $1 AND user_id = $2 AND is_official = FALSE
            FOR UPDATE
            "#,
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;

        let Some(row) = row else {
            return Err(AppError::NotFound("Food not found".into()));
        };
        if row.deleted_at.is_some() {
            return Err(AppError::NotFound("Food not found".into()));
        }

        let old_details: FoodDetails = serde_json::from_value(row.details)
            .map_err(|error| AppError::Internal(format!("Invalid food details: {error}")))?;
        let canonical_old = canonical_food_details(&old_details);

        let new_name = trimmed_name.unwrap_or_else(|| row.name.clone());
        let mut new_details = old_details;
        if let Some(calories) = patch.calories {
            new_details.nutrition_per100.calories = calories;
        }
        if let Some(protein) = patch.protein {
            new_details.nutrition_per100.protein = protein;
        }
        if let Some(carbs) = patch.carbs {
            new_details.nutrition_per100.carbs = carbs;
        }
        if let Some(fat) = patch.fat {
            new_details.nutrition_per100.fat = fat;
        }
        if let Some(fiber) = patch.fiber {
            new_details.nutrition_per100.fiber = fiber;
        }
        if let Some(sodium_mg) = patch.sodium_mg {
            new_details.nutrition_per100.sodium_mg = sodium_mg;
        }
        if let Some(cholesterol_mg) = patch.cholesterol_mg {
            new_details.nutrition_per100.cholesterol_mg = cholesterol_mg;
        }
        if let Some(changes) = &patch.extended_nutrition {
            if changes.is_empty() {
                return Err(AppError::BadRequest(
                    "extendedNutrition cannot be empty".into(),
                ));
            }
            let nutrients = &mut new_details.nutrition_per100.extended_nutrition;
            for (key, value) in changes {
                if let Some(value) = value {
                    nutrients.insert(key.clone(), *value);
                } else if EXTENDED_NUTRIENT_KEYS.contains(&key.as_str()) {
                    nutrients.remove(key);
                } else {
                    return Err(AppError::BadRequest(format!(
                        "Unknown extended nutrient: {key}"
                    )));
                }
            }
        }
        if let Some(portions) = &patch.portions {
            new_details.portions = portions.clone();
        }
        if let Some(chilean_seals) = &patch.chilean_seals {
            new_details.chilean_seals = chilean_seals.clone();
        }
        if let Some(brand) = &patch.brand {
            new_details.brand = normalize_optional_brand(brand.clone());
        }
        if let Some(category) = &patch.category {
            new_details.category = category.clone();
        }
        if let Some(typical_time) = &patch.typical_time {
            new_details.typical_time = typical_time.clone();
        }
        new_details.normalize();
        new_details.validate()?;

        let canonical_new = canonical_food_details(&new_details);
        if new_name == row.name && canonical_new == canonical_old {
            return Err(AppError::BadRequest("Patch produces no changes".into()));
        }

        if patch.name.is_some() && new_name.to_lowercase() != row.name.trim().to_lowercase() {
            let duplicate_exists: bool = sqlx::query_scalar(
                r#"
                SELECT EXISTS(
                    SELECT 1
                    FROM meal_templates
                    WHERE user_id = $1
                      AND is_official = FALSE
                      AND deleted_at IS NULL
                      AND lower(btrim(name)) = lower(btrim($2))
                      AND id <> $3
                )
                "#,
            )
            .bind(user_id)
            .bind(&new_name)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            if duplicate_exists {
                return Err(AppError::Conflict(
                    "A personal food with the same name already exists".into(),
                ));
            }
        }

        let details_json = serde_json::to_value(&canonical_new)
            .map_err(|error| AppError::Internal(error.to_string()))?;
        let updated = sqlx::query_as::<_, MealTemplateRow>(
            r#"
            UPDATE meal_templates
            SET name = $3,
                details = $4,
                updated_at = GREATEST(
                    floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                    updated_at + 1
                )
            WHERE id = $1
              AND user_id = $2
              AND is_official = FALSE
              AND deleted_at IS NULL
            RETURNING id, user_id, is_official, name, details, source_provider, external_id,
                      updated_at, deleted_at
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(&new_name)
        .bind(details_json)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        food_template_from_row(updated)
    }

    pub async fn soft_delete_personal_food(
        &self,
        user_id: i32,
        id: Uuid,
    ) -> Result<(i64, bool), AppError> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query_as::<_, (i64, Option<i64>)>(
            r#"
            SELECT updated_at, deleted_at
            FROM meal_templates
            WHERE id = $1 AND user_id = $2 AND is_official = FALSE
            FOR UPDATE
            "#,
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;

        let Some((updated_at, deleted_at)) = row else {
            return Err(AppError::NotFound("Food not found".into()));
        };
        if deleted_at.is_some() {
            tx.commit().await?;
            return Ok((updated_at, true));
        }

        let new_ts: i64 = sqlx::query_scalar(
            r#"
            WITH next_ts AS (
                SELECT GREATEST(
                    floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                    $3::bigint + 1
                ) AS ts
            )
            UPDATE meal_templates
            SET deleted_at = next_ts.ts,
                updated_at = next_ts.ts
            FROM next_ts
            WHERE meal_templates.id = $1
              AND meal_templates.user_id = $2
              AND meal_templates.is_official = FALSE
              AND meal_templates.deleted_at IS NULL
            RETURNING meal_templates.updated_at
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(updated_at)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok((new_ts, false))
    }

    #[allow(dead_code)]
    pub async fn get_food_template(
        &self,
        user_id: i32,
        id: Uuid,
    ) -> Result<Option<FoodTemplate>, AppError> {
        let row = sqlx::query_as::<_, MealTemplateRow>(
            r#"
            SELECT id, user_id, is_official, name, details, source_provider, external_id,
                   updated_at, deleted_at
            FROM meal_templates
            WHERE id = $1
              AND deleted_at IS NULL
              AND (user_id = $2 OR is_official = TRUE)
            "#,
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;
        row.map(food_template_from_row).transpose()
    }

    #[allow(dead_code)]
    pub async fn create_consumption(
        &self,
        user_id: i32,
        id: Uuid,
        template_id: Uuid,
        quantity: f64,
        portion_id: Option<&str>,
        consumed_at: i64,
    ) -> Result<(Consumption, bool), AppError> {
        let mut tx = self.pool.begin().await?;
        let template = get_food_template_in_tx(&mut tx, user_id, template_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Food not found".into()))?;
        let (canonical_quantity, entry) = template.details.entry_for(quantity, portion_id)?;
        let snapshot = serde_json::to_value(template.details.snapshot())
            .map_err(|error| AppError::Internal(error.to_string()))?;
        let entry_snapshot =
            serde_json::to_value(&entry).map_err(|error| AppError::Internal(error.to_string()))?;
        let result = sqlx::query(
            r#"
            INSERT INTO meal_logs
                (id, user_id, template_id, name_snapshot, nutrition_snapshot,
                 canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at)
            VALUES
                ($1, $2, $3, $4, $5, $6, $7, $8,
                 floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                 NULL)
            ON CONFLICT (id) DO NOTHING
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(template_id)
        .bind(&template.name)
        .bind(snapshot)
        .bind(canonical_quantity)
        .bind(entry_snapshot)
        .bind(consumed_at)
        .execute(&mut *tx)
        .await?;

        let row = get_consumption_in_tx(&mut tx, user_id, id)
            .await?
            .ok_or_else(|| AppError::Conflict("operationId is already in use".into()))?;
        tx.commit().await?;
        Ok((row, result.rows_affected() == 1))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn create_mcp_consumption(
        &self,
        user_id: i32,
        operation_id: Uuid,
        template_id: Uuid,
        quantity: f64,
        portion_id: Option<&str>,
        time_intent: &LogFoodTimeIntent,
        confirm_duplicate_of_log_id: Option<Uuid>,
    ) -> Result<CreateMcpConsumptionOutcome, AppError> {
        self.create_mcp_consumption_inner(
            user_id,
            operation_id,
            template_id,
            quantity,
            portion_id,
            time_intent,
            confirm_duplicate_of_log_id,
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            false,
        )
        .await
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn create_mcp_consumption_with_hooks(
        &self,
        user_id: i32,
        operation_id: Uuid,
        template_id: Uuid,
        quantity: f64,
        portion_id: Option<&str>,
        time_intent: &LogFoodTimeIntent,
        confirm_duplicate_of_log_id: Option<Uuid>,
        now_resolver: Option<SantiagoNowResolver>,
        now_ms_override: Option<i64>,
        after_food_log_lock: Option<AsyncTestHook>,
        fail_before_commit: bool,
    ) -> Result<CreateMcpConsumptionOutcome, AppError> {
        self.create_mcp_consumption_inner(
            user_id,
            operation_id,
            template_id,
            quantity,
            portion_id,
            time_intent,
            confirm_duplicate_of_log_id,
            now_resolver,
            now_ms_override,
            after_food_log_lock,
            fail_before_commit,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn create_mcp_consumption_inner(
        &self,
        user_id: i32,
        operation_id: Uuid,
        template_id: Uuid,
        quantity: f64,
        portion_id: Option<&str>,
        time_intent: &LogFoodTimeIntent,
        confirm_duplicate_of_log_id: Option<Uuid>,
        now_resolver: Option<SantiagoNowResolver>,
        #[cfg(test)] now_ms_override: Option<i64>,
        #[cfg(test)] after_food_log_lock: Option<AsyncTestHook>,
        fail_before_commit: bool,
    ) -> Result<CreateMcpConsumptionOutcome, AppError> {
        validate_positive("quantity", quantity)?;
        if let Some(portion_id) = portion_id
            && (portion_id.trim().is_empty() || portion_id.chars().count() > 80)
        {
            return Err(AppError::BadRequest(
                "portionId must contain between 1 and 80 characters and cannot be blank".into(),
            ));
        }
        let explicit_consumed_at = match time_intent {
            LogFoodTimeIntent::Omitted => None,
            LogFoodTimeIntent::Explicit { date, time } => {
                Some(self.local_datetime_to_epoch(date, time).await?)
            }
        };
        let intent = LogFoodIntentV1 {
            food_id: template_id,
            entered_quantity: canonical_f64(quantity),
            portion_id: portion_id.map(str::to_owned),
            time_intent: time_intent.clone(),
            confirm_duplicate_of_log_id,
        };

        let mut tx = self.pool.begin().await?;
        lock_mcp_receipt_key(&mut tx, user_id, McpToolKind::LogFood, operation_id).await?;

        if let Some(receipt) =
            get_mcp_receipt_in_tx(&mut tx, user_id, McpToolKind::LogFood, operation_id).await?
        {
            if receipt.schema_version != MCP_RECEIPT_SCHEMA_VERSION {
                return Err(AppError::Internal(
                    "Unsupported MCP receipt schema version".into(),
                ));
            }
            let stored_intent: LogFoodIntentV1 =
                serde_json::from_value::<LogFoodIntentV1>(receipt.request_intent)
                    .map_err(|error| {
                        AppError::Internal(format!("Invalid MCP log_food receipt intent: {error}"))
                    })?
                    .canonicalize();
            if stored_intent != intent {
                return Err(AppError::Conflict(
                    "This operationId was already used for a different log_food request. Inspect get_daily_log first to verify whether the consumption was already logged; reuse the original arguments to replay that operation, or confirm and generate a new operationId for a different log.".into(),
                ));
            }
            let stored_baseline: LogFoodBaselineV1 =
                serde_json::from_value::<LogFoodBaselineV1>(receipt.target_state)
                    .map_err(|error| {
                        AppError::Internal(format!(
                            "Invalid MCP log_food receipt target state: {error}"
                        ))
                    })?
                    .canonicalize();
            let row = sqlx::query_as::<_, MealLogRow>(
                r#"
                SELECT id, user_id, template_id, name_snapshot, nutrition_snapshot,
                       source_provider, external_id, canonical_quantity, entry_snapshot,
                       consumed_at, updated_at, deleted_at
                FROM meal_logs
                WHERE id = $1 AND user_id = $2
                "#,
            )
            .bind(operation_id)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
            let Some(row) = row else {
                return Err(AppError::Conflict(
                    "The food log created by this operationId was deleted or modified. Inspect the daily log before making a new mutation with a new operationId.".into(),
                ));
            };
            if row.deleted_at.is_some() {
                return Err(AppError::Conflict(
                    "The food log created by this operationId was deleted or modified. Inspect the daily log before making a new mutation with a new operationId.".into(),
                ));
            }
            let (consumption, current_baseline) = consumption_and_baseline_from_row(row)?;
            if current_baseline != stored_baseline {
                return Err(AppError::Conflict(
                    "The food log created by this operationId was deleted or modified. Inspect the daily log before making a new mutation with a new operationId.".into(),
                ));
            }
            tx.commit().await?;
            return Ok(CreateMcpConsumptionOutcome::AlreadyLogged(consumption));
        }

        let is_automatic_time = matches!(time_intent, LogFoodTimeIntent::Omitted);
        // Acyclic lock ordering:
        // 1. mcp_receipt advisory lock
        // 2. mcp_food_log_auto advisory lock for (user_id, template_id) [automatic-time only]
        // 3. mcp_food_log_slot advisory lock for (user_id, template_id, consumed_at)
        // 4. FOR SHARE row lock on meal_templates
        if is_automatic_time {
            lock_mcp_food_log_auto_key(&mut tx, user_id, template_id).await?;
        }

        let consumed_at = match explicit_consumed_at {
            Some(consumed_at) => consumed_at,
            None => {
                let (date, time) = match now_resolver {
                    Some(resolver) => resolver()?,
                    None => current_santiago_datetime_in_tx(&mut tx).await?,
                };
                local_datetime_to_epoch_in_tx(&mut tx, &date, &time).await?
            }
        };
        lock_mcp_food_log_slot_key(&mut tx, user_id, template_id, consumed_at).await?;
        #[cfg(test)]
        if let Some(hook) = after_food_log_lock {
            hook.await;
        }

        let template = get_food_template_in_tx(&mut tx, user_id, template_id)
            .await?
            .ok_or_else(|| AppError::NotFound("Food not found".into()))?;
        let (canonical_quantity, entry) = template.details.entry_for(quantity, portion_id)?;
        let now_ms = {
            #[cfg(test)]
            {
                match now_ms_override {
                    Some(ms) => ms,
                    None => current_epoch_ms_in_tx(&mut tx).await?,
                }
            }
            #[cfg(not(test))]
            {
                current_epoch_ms_in_tx(&mut tx).await?
            }
        };
        if let Some(duplicate) = find_recent_duplicate_meal_log_in_tx(
            &mut tx,
            user_id,
            template_id,
            consumed_at,
            canonical_quantity,
            is_automatic_time,
            confirm_duplicate_of_log_id,
            now_ms,
            &[operation_id],
        )
        .await?
        {
            return Ok(CreateMcpConsumptionOutcome::RecentDuplicate(duplicate));
        }
        let snapshot = serde_json::to_value(template.details.snapshot())
            .map_err(|error| AppError::Internal(error.to_string()))?;
        let entry_snapshot =
            serde_json::to_value(&entry).map_err(|error| AppError::Internal(error.to_string()))?;
        let inserted = sqlx::query_as::<_, MealLogRow>(
            r#"
            INSERT INTO meal_logs
                (id, user_id, template_id, name_snapshot, nutrition_snapshot,
                 canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at)
            VALUES
                ($1, $2, $3, $4, $5, $6, $7, $8,
                 floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                 NULL)
            ON CONFLICT (id) DO NOTHING
            RETURNING id, user_id, template_id, name_snapshot, nutrition_snapshot,
                      source_provider, external_id, canonical_quantity, entry_snapshot,
                      consumed_at, updated_at, deleted_at
            "#,
        )
        .bind(operation_id)
        .bind(user_id)
        .bind(template_id)
        .bind(&template.name)
        .bind(snapshot)
        .bind(canonical_quantity)
        .bind(entry_snapshot)
        .bind(consumed_at)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = inserted else {
            return Err(AppError::Conflict(
                "This operationId is already in use without a matching MCP receipt. Inspect current state and generate a new operationId for a new request.".into(),
            ));
        };
        let (consumption, baseline) = consumption_and_baseline_from_row(row)?;
        let request_intent_json =
            serde_json::to_value(&intent).map_err(|error| AppError::Internal(error.to_string()))?;
        let target_state_json = serde_json::to_value(&baseline)
            .map_err(|error| AppError::Internal(error.to_string()))?;
        insert_mcp_receipt_in_tx(
            &mut tx,
            user_id,
            McpToolKind::LogFood,
            operation_id,
            &request_intent_json,
            &target_state_json,
            Some(now_ms),
        )
        .await?;

        if fail_before_commit {
            return Err(AppError::Internal(
                "Injected pre-commit failure for MCP receipt test".into(),
            ));
        }

        tx.commit().await?;
        Ok(CreateMcpConsumptionOutcome::Logged(consumption))
    }

    pub async fn log_mcp_meal(
        &self,
        user_id: i32,
        operation_id: Uuid,
        date: &str,
        time: &str,
        items: &[LogMealItemInput],
    ) -> Result<LogMealOutcome, LogMealError> {
        self.log_mcp_meal_inner(
            user_id,
            operation_id,
            date,
            time,
            items,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            false,
        )
        .await
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn log_mcp_meal_with_hooks(
        &self,
        user_id: i32,
        operation_id: Uuid,
        date: &str,
        time: &str,
        items: &[LogMealItemInput],
        before_name_locks: Option<AsyncTestHook>,
        after_name_locks: Option<AsyncTestHook>,
        after_food_log_lock: Option<AsyncTestHook>,
        after_existing_lock: Option<AsyncTestHook>,
        now_ms_override: Option<i64>,
        fail_before_commit: bool,
    ) -> Result<LogMealOutcome, LogMealError> {
        self.log_mcp_meal_inner(
            user_id,
            operation_id,
            date,
            time,
            items,
            before_name_locks,
            after_name_locks,
            after_food_log_lock,
            after_existing_lock,
            now_ms_override,
            fail_before_commit,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn log_mcp_meal_inner(
        &self,
        user_id: i32,
        operation_id: Uuid,
        date: &str,
        time: &str,
        items: &[LogMealItemInput],
        #[cfg(test)] before_name_locks: Option<AsyncTestHook>,
        #[cfg(test)] after_name_locks: Option<AsyncTestHook>,
        #[cfg(test)] after_food_log_lock: Option<AsyncTestHook>,
        #[cfg(test)] mut after_existing_lock: Option<AsyncTestHook>,
        #[cfg(test)] now_ms_override: Option<i64>,
        fail_before_commit: bool,
    ) -> Result<LogMealOutcome, LogMealError> {
        if !(1..=MAX_LOG_MEAL_ITEMS).contains(&items.len()) {
            return Err(LogMealError::BadRequest {
                item_index: None,
                message: format!("items must contain between 1 and {MAX_LOG_MEAL_ITEMS} items"),
            });
        }
        chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| {
            LogMealError::BadRequest {
                item_index: None,
                message: "date must use YYYY-MM-DD".into(),
            }
        })?;
        chrono::NaiveTime::parse_from_str(time, "%H:%M").map_err(|_| LogMealError::BadRequest {
            item_index: None,
            message: "time must use HH:MM".into(),
        })?;

        let mut intent_items = Vec::with_capacity(items.len());
        for (item_index, item) in items.iter().enumerate() {
            match item {
                LogMealItemInput::Existing {
                    food_id,
                    quantity,
                    portion_id,
                    confirm_duplicate_of_log_id,
                } => {
                    validate_positive("quantity", *quantity)
                        .map_err(|err| LogMealError::from_app_error(err, Some(item_index)))?;
                    if let Some(portion_id) = portion_id.as_deref()
                        && (portion_id.trim().is_empty() || portion_id.chars().count() > 80)
                    {
                        return Err(LogMealError::BadRequest {
                            item_index: Some(item_index),
                            message: "portionId must contain between 1 and 80 characters and cannot be blank".into(),
                        });
                    }
                    intent_items.push(LogMealIntentItemV1::Existing {
                        food_id: *food_id,
                        quantity: canonical_f64(*quantity),
                        portion_id: portion_id.clone(),
                        confirm_duplicate_of_log_id: *confirm_duplicate_of_log_id,
                    });
                }
                LogMealItemInput::New {
                    name,
                    details,
                    quantity,
                    portion_id,
                } => {
                    validate_positive("quantity", *quantity)
                        .map_err(|err| LogMealError::from_app_error(err, Some(item_index)))?;
                    if let Some(portion_id) = portion_id.as_deref()
                        && (portion_id.trim().is_empty() || portion_id.chars().count() > 80)
                    {
                        return Err(LogMealError::BadRequest {
                            item_index: Some(item_index),
                            message: "portionId must contain between 1 and 80 characters and cannot be blank".into(),
                        });
                    }
                    let trimmed_name = name.trim();
                    if trimmed_name.is_empty() {
                        return Err(LogMealError::BadRequest {
                            item_index: Some(item_index),
                            message: "name cannot be empty".into(),
                        });
                    }
                    let mut normalized_details = details.clone();
                    normalized_details.normalize();
                    normalized_details
                        .validate()
                        .map_err(|err| LogMealError::from_app_error(err, Some(item_index)))?;
                    let canonical_details = canonical_food_details(&normalized_details);
                    intent_items.push(LogMealIntentItemV1::New {
                        name: trimmed_name.to_owned(),
                        details: canonical_details,
                        quantity: canonical_f64(*quantity),
                        portion_id: portion_id.clone(),
                    });
                }
            }
        }

        let intent = LogMealIntentV1 {
            date: date.to_owned(),
            time: time.to_owned(),
            items: intent_items,
        };

        let mut tx = self.pool.begin().await?;
        // Acyclic lock ordering:
        // 1. mcp_receipt advisory lock
        // 2. sorted distinct personal_food_create advisory locks for all New items
        // 3. sorted distinct mcp_food_log_slot advisory locks for all Existing items
        // 4. FOR SHARE row locks on Existing meal_templates
        lock_mcp_receipt_key(&mut tx, user_id, McpToolKind::LogMeal, operation_id)
            .await
            .map_err(|err| LogMealError::from_app_error(err, None))?;

        if let Some(receipt) =
            get_mcp_receipt_in_tx(&mut tx, user_id, McpToolKind::LogMeal, operation_id)
                .await
                .map_err(|err| LogMealError::from_app_error(err, None))?
        {
            if receipt.schema_version != MCP_RECEIPT_SCHEMA_VERSION {
                return Err(LogMealError::Internal(
                    "Unsupported MCP receipt schema version".into(),
                ));
            }
            let stored_intent: LogMealIntentV1 =
                serde_json::from_value::<LogMealIntentV1>(receipt.request_intent)
                    .map_err(|error| {
                        LogMealError::Internal(format!(
                            "Invalid MCP log_meal receipt intent: {error}"
                        ))
                    })?
                    .canonicalize();
            if stored_intent != intent {
                return Err(LogMealError::Conflict {
                    item_index: None,
                    message: "This operationId was already used for a different log_meal request. Inspect get_daily_log first to verify whether the meal was already logged; reuse the original arguments to replay that operation, or confirm and generate a new operationId for a different meal.".into(),
                });
            }
            let stored_result: LogMealReceiptResultV1 = serde_json::from_value::<
                LogMealReceiptResultV1,
            >(receipt.target_state)
            .map_err(|error| {
                LogMealError::Internal(format!(
                    "Invalid MCP log_meal receipt target state: {error}"
                ))
            })?;
            tx.commit().await?;
            return Ok(LogMealOutcome {
                result: LogMealResult {
                    operation_id,
                    consumed_at: stored_result.consumed_at,
                    items: stored_result.items,
                },
                committed_fresh: false,
                created_any_food: false,
            });
        }

        let name_lock_keys: std::collections::BTreeSet<String> = intent
            .items
            .iter()
            .filter_map(|item| match item {
                LogMealIntentItemV1::New { name, .. } => Some(name.to_lowercase()),
                LogMealIntentItemV1::Existing { .. } => None,
            })
            .collect();

        #[cfg(test)]
        if let Some(hook) = before_name_locks {
            hook.await;
        }
        for key in &name_lock_keys {
            lock_personal_food_create_key(&mut tx, user_id, key)
                .await
                .map_err(|err| LogMealError::from_app_error(err, None))?;
        }
        #[cfg(test)]
        if let Some(hook) = after_name_locks {
            hook.await;
        }

        let consumed_at = local_datetime_to_epoch_in_tx(&mut tx, date, time)
            .await
            .map_err(|err| LogMealError::from_app_error(err, None))?;
        let food_log_lock_keys: std::collections::BTreeSet<Uuid> = intent
            .items
            .iter()
            .filter_map(|item| match item {
                LogMealIntentItemV1::Existing { food_id, .. } => Some(*food_id),
                LogMealIntentItemV1::New { .. } => None,
            })
            .collect();
        for food_id in &food_log_lock_keys {
            lock_mcp_food_log_slot_key(&mut tx, user_id, *food_id, consumed_at)
                .await
                .map_err(|err| LogMealError::from_app_error(err, None))?;
        }
        #[cfg(test)]
        if let Some(hook) = after_food_log_lock {
            hook.await;
        }
        let now_ms = {
            #[cfg(test)]
            {
                match now_ms_override {
                    Some(ms) => ms,
                    None => current_epoch_ms_in_tx(&mut tx)
                        .await
                        .map_err(|err| LogMealError::from_app_error(err, None))?,
                }
            }
            #[cfg(not(test))]
            {
                current_epoch_ms_in_tx(&mut tx)
                    .await
                    .map_err(|err| LogMealError::from_app_error(err, None))?
            }
        };

        let mut created_new_foods: Vec<(usize, Uuid, String, FoodDetails)> = Vec::new();
        let mut committed_items = Vec::with_capacity(intent.items.len());

        for (item_index, item) in intent.items.iter().enumerate() {
            match item {
                LogMealIntentItemV1::New {
                    name,
                    details,
                    quantity,
                    portion_id,
                } => {
                    let lower_name = name.to_lowercase();
                    if let Some((earlier_item_index, _, _, _)) =
                        created_new_foods
                            .iter()
                            .find(|(_, _, prev_lower, prev_details)| {
                                *prev_lower == lower_name
                                    && personal_food_matches_identity(prev_details, details)
                            })
                    {
                        return Err(LogMealError::IntraBatchDuplicatePersonalFood {
                            item_index,
                            earlier_item_index: *earlier_item_index,
                        });
                    }

                    let exclude_ids: Vec<Uuid> =
                        created_new_foods.iter().map(|(_, id, _, _)| *id).collect();
                    if let Some(duplicate) = find_duplicate_personal_foods_excluding_in_tx(
                        &mut tx,
                        user_id,
                        name,
                        &exclude_ids,
                        details,
                    )
                    .await
                    .map_err(|err| LogMealError::from_app_error(err, Some(item_index)))?
                    {
                        return Err(LogMealError::DuplicatePersonalFood {
                            item_index,
                            duplicate,
                        });
                    }

                    let (canonical_quantity, entry) = details
                        .entry_for(*quantity, portion_id.as_deref())
                        .map_err(|err| LogMealError::from_app_error(err, Some(item_index)))?;

                    let food_id = Uuid::new_v4();
                    let details_json = serde_json::to_value(details)
                        .map_err(|error| LogMealError::Internal(error.to_string()))?;
                    sqlx::query(
                        r#"
                        INSERT INTO meal_templates
                            (id, user_id, is_official, name, details, updated_at, deleted_at)
                        VALUES
                            ($1, $2, FALSE, $3, $4,
                             floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                             NULL)
                        "#,
                    )
                    .bind(food_id)
                    .bind(user_id)
                    .bind(name)
                    .bind(details_json)
                    .execute(&mut *tx)
                    .await?;

                    let log_id = Uuid::new_v4();
                    let snapshot = serde_json::to_value(details.snapshot())
                        .map_err(|error| LogMealError::Internal(error.to_string()))?;
                    let entry_snapshot = serde_json::to_value(&entry)
                        .map_err(|error| LogMealError::Internal(error.to_string()))?;
                    sqlx::query(
                        r#"
                        INSERT INTO meal_logs
                            (id, user_id, template_id, name_snapshot, nutrition_snapshot,
                             canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at)
                        VALUES
                            ($1, $2, $3, $4, $5, $6, $7, $8,
                             floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                             NULL)
                        "#,
                    )
                    .bind(log_id)
                    .bind(user_id)
                    .bind(food_id)
                    .bind(name)
                    .bind(snapshot)
                    .bind(canonical_quantity)
                    .bind(entry_snapshot)
                    .bind(consumed_at)
                    .execute(&mut *tx)
                    .await?;

                    created_new_foods.push((item_index, food_id, lower_name, details.clone()));
                    committed_items.push(LogMealCommittedItem {
                        item_index,
                        food_id,
                        log_id,
                        created_food: true,
                    });
                }
                LogMealIntentItemV1::Existing {
                    food_id,
                    quantity,
                    portion_id,
                    confirm_duplicate_of_log_id,
                } => {
                    let template = get_food_template_in_tx(&mut tx, user_id, *food_id)
                        .await
                        .map_err(|err| LogMealError::from_app_error(err, Some(item_index)))?
                        .ok_or_else(|| LogMealError::NotFound {
                            item_index,
                            message: "Food not found".into(),
                        })?;

                    #[cfg(test)]
                    if let Some(hook) = after_existing_lock.take() {
                        hook.await;
                    }

                    let (canonical_quantity, entry) = template
                        .details
                        .entry_for(*quantity, portion_id.as_deref())
                        .map_err(|err| LogMealError::from_app_error(err, Some(item_index)))?;

                    let inserted_log_ids: Vec<Uuid> =
                        committed_items.iter().map(|item| item.log_id).collect();
                    if let Some(duplicate) = find_recent_duplicate_meal_log_in_tx(
                        &mut tx,
                        user_id,
                        *food_id,
                        consumed_at,
                        canonical_quantity,
                        false,
                        *confirm_duplicate_of_log_id,
                        now_ms,
                        &inserted_log_ids,
                    )
                    .await
                    .map_err(|err| LogMealError::from_app_error(err, Some(item_index)))?
                    {
                        return Err(LogMealError::RecentDuplicateMealLog {
                            item_index,
                            duplicate,
                        });
                    }

                    let log_id = Uuid::new_v4();
                    let snapshot = serde_json::to_value(template.details.snapshot())
                        .map_err(|error| LogMealError::Internal(error.to_string()))?;
                    let entry_snapshot = serde_json::to_value(&entry)
                        .map_err(|error| LogMealError::Internal(error.to_string()))?;
                    sqlx::query(
                        r#"
                        INSERT INTO meal_logs
                            (id, user_id, template_id, name_snapshot, nutrition_snapshot,
                             canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at)
                        VALUES
                            ($1, $2, $3, $4, $5, $6, $7, $8,
                             floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
                             NULL)
                        "#,
                    )
                    .bind(log_id)
                    .bind(user_id)
                    .bind(*food_id)
                    .bind(&template.name)
                    .bind(snapshot)
                    .bind(canonical_quantity)
                    .bind(entry_snapshot)
                    .bind(consumed_at)
                    .execute(&mut *tx)
                    .await?;

                    committed_items.push(LogMealCommittedItem {
                        item_index,
                        food_id: *food_id,
                        log_id,
                        created_food: false,
                    });
                }
            }
        }

        let receipt_result = LogMealReceiptResultV1 {
            consumed_at,
            items: committed_items.clone(),
        };
        let request_intent_json = serde_json::to_value(&intent)
            .map_err(|error| LogMealError::Internal(error.to_string()))?;
        let target_state_json = serde_json::to_value(&receipt_result)
            .map_err(|error| LogMealError::Internal(error.to_string()))?;
        insert_mcp_receipt_in_tx(
            &mut tx,
            user_id,
            McpToolKind::LogMeal,
            operation_id,
            &request_intent_json,
            &target_state_json,
            Some(now_ms),
        )
        .await
        .map_err(|err| LogMealError::from_app_error(err, None))?;

        if fail_before_commit {
            return Err(LogMealError::Internal(
                "Injected pre-commit failure for log_meal test".into(),
            ));
        }

        tx.commit().await?;
        Ok(LogMealOutcome {
            result: LogMealResult {
                operation_id,
                consumed_at,
                items: committed_items,
            },
            committed_fresh: true,
            created_any_food: !created_new_foods.is_empty(),
        })
    }

    pub async fn get_daily_consumptions(
        &self,
        user_id: i32,
        date: &str,
    ) -> Result<Vec<Consumption>, AppError> {
        chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| AppError::BadRequest("date must use YYYY-MM-DD".into()))?;
        let (start, end) = self.day_bounds(date).await?;
        let rows = sqlx::query_as::<_, MealLogRow>(
            r#"
            SELECT id, user_id, template_id, name_snapshot, nutrition_snapshot,
                   source_provider, external_id, canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at
            FROM meal_logs
            WHERE user_id = $1
              AND deleted_at IS NULL
              AND consumed_at >= $2
              AND consumed_at < $3
            ORDER BY consumed_at ASC, id ASC
            "#,
        )
        .bind(user_id)
        .bind(start)
        .bind(end)
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(consumption_from_row).collect()
    }

    pub async fn update_consumption(
        &self,
        user_id: i32,
        id: Uuid,
        quantity: Option<f64>,
        consumed_at: Option<i64>,
    ) -> Result<Consumption, AppError> {
        if quantity.is_none() && consumed_at.is_none() {
            return Err(AppError::BadRequest(
                "At least one of quantity or consumedAt is required".into(),
            ));
        }
        let mut tx = self.pool.begin().await?;
        let current = get_consumption_in_tx(&mut tx, user_id, id)
            .await?
            .ok_or_else(|| AppError::NotFound("Consumption not found".into()))?;
        let (canonical_quantity, entry) = if let Some(quantity) = quantity {
            validate_positive("quantity", quantity)?;
            match &current.entry.portion_snapshot {
                Some(portion) => {
                    let canonical =
                        quantity / portion.portion_quantity * portion.canonical_quantity;
                    let entry = MealLogEntry {
                        entered_quantity: quantity,
                        portion_snapshot: Some(portion.clone()),
                    };
                    entry.validate(canonical)?;
                    (canonical, entry)
                }
                None => {
                    let entry = MealLogEntry {
                        entered_quantity: quantity,
                        portion_snapshot: None,
                    };
                    entry.validate(quantity)?;
                    (quantity, entry)
                }
            }
        } else {
            (current.canonical_quantity, current.entry.clone())
        };
        let entry_snapshot =
            serde_json::to_value(&entry).map_err(|error| AppError::Internal(error.to_string()))?;
        let row = sqlx::query_as::<_, MealLogRow>(
            r#"
            UPDATE meal_logs
            SET canonical_quantity = $3,
                entry_snapshot = $4,
                consumed_at = COALESCE($5, consumed_at),
                updated_at = floor(extract(epoch from clock_timestamp()) * 1000)::bigint
            WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
            RETURNING id, user_id, template_id, name_snapshot,
                      nutrition_snapshot, source_provider, external_id,
                      canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at
            "#,
        )
        .bind(id)
        .bind(user_id)
        .bind(canonical_quantity)
        .bind(entry_snapshot)
        .bind(consumed_at)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        consumption_from_row(row)
    }

    pub async fn soft_delete_consumption(
        &self,
        user_id: i32,
        id: Uuid,
    ) -> Result<Consumption, AppError> {
        let row = sqlx::query_as::<_, MealLogRow>(
            r#"
            UPDATE meal_logs
            SET deleted_at = COALESCE(
                    deleted_at,
                    floor(extract(epoch from clock_timestamp()) * 1000)::bigint
                ),
                updated_at = CASE
                    WHEN deleted_at IS NULL
                    THEN floor(extract(epoch from clock_timestamp()) * 1000)::bigint
                    ELSE updated_at
                END
            WHERE id = $1 AND user_id = $2
            RETURNING id, user_id, template_id, name_snapshot,
                      nutrition_snapshot, source_provider, external_id, canonical_quantity, entry_snapshot,
                      consumed_at, updated_at, deleted_at
            "#,
        )
        .bind(id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| AppError::NotFound("Consumption not found".into()))?;
        consumption_from_row(row)
    }

    pub async fn batch_soft_delete_consumptions(
        &self,
        user_id: i32,
        log_ids: &[Uuid],
    ) -> Result<BatchDeleteFoodLogResult, AppError> {
        self.batch_soft_delete_consumptions_impl(
            user_id,
            log_ids,
            #[cfg(test)]
            None,
        )
        .await
    }

    #[cfg(test)]
    async fn batch_soft_delete_consumptions_with_hook(
        &self,
        user_id: i32,
        log_ids: &[Uuid],
        after_lock: Option<AsyncTestHook>,
    ) -> Result<BatchDeleteFoodLogResult, AppError> {
        self.batch_soft_delete_consumptions_impl(user_id, log_ids, after_lock)
            .await
    }

    async fn batch_soft_delete_consumptions_impl(
        &self,
        user_id: i32,
        log_ids: &[Uuid],
        #[cfg(test)] after_lock: Option<AsyncTestHook>,
    ) -> Result<BatchDeleteFoodLogResult, AppError> {
        use std::collections::{HashMap, HashSet};

        if log_ids.is_empty() || log_ids.len() > MAX_BATCH_DELETE_FOOD_LOG_IDS {
            return Err(AppError::BadRequest(
                "logIds must contain between 1 and 30 items".into(),
            ));
        }

        let mut seen = HashSet::with_capacity(log_ids.len());
        for id in log_ids {
            if !seen.insert(*id) {
                return Err(AppError::BadRequest(
                    "logIds must not contain duplicate IDs".into(),
                ));
            }
        }

        let mut sorted_ids = log_ids.to_vec();
        sorted_ids.sort_unstable();

        let mut tx = self.pool.begin().await?;

        // Lock owned rows in deterministic ascending UUID order using a narrow projection so
        // deletion never fails on historical nutrition_snapshot / entry_snapshot decoding.
        let locked_rows: Vec<(Uuid, i64, Option<i64>)> = sqlx::query_as(
            r#"
            SELECT id, updated_at, deleted_at
            FROM meal_logs
            WHERE user_id = $1 AND id = ANY($2)
            ORDER BY id ASC
            FOR UPDATE
            "#,
        )
        .bind(user_id)
        .bind(&sorted_ids)
        .fetch_all(&mut *tx)
        .await?;

        #[cfg(test)]
        if let Some(hook) = after_lock {
            hook.await;
        }

        if locked_rows.len() != sorted_ids.len() {
            return Err(AppError::NotFound("Consumption not found".into()));
        }

        let mut active_ids = Vec::with_capacity(locked_rows.len());
        let mut persisted: HashMap<Uuid, (BatchDeleteFoodLogStatus, i64)> =
            HashMap::with_capacity(locked_rows.len());

        for (id, updated_at, deleted_at) in locked_rows {
            if deleted_at.is_some() {
                persisted.insert(id, (BatchDeleteFoodLogStatus::AlreadyDeleted, updated_at));
            } else {
                active_ids.push(id);
            }
        }

        if !active_ids.is_empty() {
            // Unlike single soft_delete_consumption (which uses wall-clock ms directly),
            // advance each active row's revision monotonically via GREATEST(now_ms, updated_at + 1)
            // so same-millisecond or future-dated rows remain visible to pull_meal_logs cursors.
            let updated_rows: Vec<(Uuid, i64, Option<i64>)> = sqlx::query_as(
                r#"
                WITH now_ms AS (
                    SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS ts
                )
                UPDATE meal_logs
                SET deleted_at = GREATEST(now_ms.ts, meal_logs.updated_at + 1),
                    updated_at = GREATEST(now_ms.ts, meal_logs.updated_at + 1)
                FROM now_ms
                WHERE meal_logs.user_id = $1
                  AND meal_logs.id = ANY($2)
                  AND meal_logs.deleted_at IS NULL
                RETURNING meal_logs.id, meal_logs.updated_at, meal_logs.deleted_at
                "#,
            )
            .bind(user_id)
            .bind(&active_ids)
            .fetch_all(&mut *tx)
            .await?;

            if updated_rows.len() != active_ids.len() {
                return Err(AppError::Internal(
                    "Batch delete updated an unexpected number of rows".into(),
                ));
            }

            for (id, updated_at, _deleted_at) in updated_rows {
                persisted.insert(id, (BatchDeleteFoodLogStatus::Deleted, updated_at));
            }
        }

        tx.commit().await?;

        let mut deleted_count = 0usize;
        let mut already_deleted_count = 0usize;
        let mut results = Vec::with_capacity(log_ids.len());

        for id in log_ids {
            let (status, updated_at) = persisted.get(id).copied().ok_or_else(|| {
                AppError::Internal("Batch delete result missing locked row".into())
            })?;
            match status {
                BatchDeleteFoodLogStatus::Deleted => deleted_count += 1,
                BatchDeleteFoodLogStatus::AlreadyDeleted => already_deleted_count += 1,
            }
            results.push(BatchDeleteFoodLogItem {
                log_id: *id,
                status,
                updated_at,
            });
        }

        Ok(BatchDeleteFoodLogResult {
            results,
            deleted_count,
            already_deleted_count,
        })
    }

    pub async fn current_santiago_date(&self) -> Result<String, AppError> {
        let date = sqlx::query_scalar::<_, String>(
            "SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santiago', 'YYYY-MM-DD')",
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(date)
    }

    #[allow(dead_code)]
    pub async fn current_santiago_datetime(&self) -> Result<(String, String), AppError> {
        let result = sqlx::query_as::<_, (String, String)>(
            r#"
            SELECT
                to_char(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santiago', 'YYYY-MM-DD'),
                to_char(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santiago', 'HH24:MI')
            "#,
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(result)
    }

    pub async fn local_datetime_to_epoch(&self, date: &str, time: &str) -> Result<i64, AppError> {
        chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| AppError::BadRequest("date must use YYYY-MM-DD".into()))?;
        chrono::NaiveTime::parse_from_str(time, "%H:%M")
            .map_err(|_| AppError::BadRequest("time must use HH:MM".into()))?;
        let (epoch, round_trip) = sqlx::query_as::<_, (i64, String)>(
            r#"
            SELECT
                floor(extract(epoch from (($1::date + $2::time)
                    AT TIME ZONE 'America/Santiago')) * 1000)::bigint,
                to_char(
                    ((($1::date + $2::time) AT TIME ZONE 'America/Santiago')
                        AT TIME ZONE 'America/Santiago'),
                    'YYYY-MM-DD HH24:MI'
                )
            "#,
        )
        .bind(date)
        .bind(time)
        .fetch_one(&self.pool)
        .await?;
        if round_trip != format!("{date} {time}") {
            return Err(AppError::BadRequest(
                "The local date/time does not exist in America/Santiago".into(),
            ));
        }
        Ok(epoch)
    }

    async fn day_bounds(&self, date: &str) -> Result<(i64, i64), AppError> {
        let bounds = sqlx::query_as::<_, (i64, i64)>(
            r#"
            SELECT
                floor(extract(epoch from ($1::date::timestamp
                    AT TIME ZONE 'America/Santiago')) * 1000)::bigint,
                floor(extract(epoch from (($1::date + 1)::timestamp
                    AT TIME ZONE 'America/Santiago')) * 1000)::bigint
            "#,
        )
        .bind(date)
        .fetch_one(&self.pool)
        .await?;
        Ok(bounds)
    }
}

fn food_template_from_row(row: MealTemplateRow) -> Result<FoodTemplate, AppError> {
    let details: FoodDetails = serde_json::from_value(row.details)
        .map_err(|error| AppError::Internal(format!("Invalid food details: {error}")))?;
    details.validate()?;
    Ok(FoodTemplate {
        id: row.id,
        name: row.name,
        is_official: row.is_official,
        details,
        updated_at: row.updated_at,
    })
}

fn decode_stored_food_template(row: MealTemplateRow) -> Result<FoodTemplate, AppError> {
    let details: FoodDetails = serde_json::from_value(row.details)
        .map_err(|_| AppError::Internal("Stored personal food details are invalid".into()))?;
    details
        .validate()
        .map_err(|_| AppError::Internal("Stored personal food details are invalid".into()))?;
    Ok(FoodTemplate {
        id: row.id,
        name: row.name,
        is_official: row.is_official,
        details,
        updated_at: row.updated_at,
    })
}

fn personal_food_matches_identity(candidate: &FoodDetails, incoming: &FoodDetails) -> bool {
    let candidate_brand =
        normalize_optional_brand(candidate.brand.clone()).map(|brand| brand.to_lowercase());
    let incoming_brand =
        normalize_optional_brand(incoming.brand.clone()).map(|brand| brand.to_lowercase());
    candidate_brand == incoming_brand
        && candidate.canonical_unit == incoming.canonical_unit
        && canonical_nutrition_values(&candidate.nutrition_per100)
            == canonical_nutrition_values(&incoming.nutrition_per100)
}

async fn lock_personal_food_create_key(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    name: &str,
) -> Result<(), AppError> {
    // 64-bit hash via hashtextextended; rare collisions between unrelated keys
    // only serialize those two transactions without affecting correctness.
    sqlx::query(
        r#"
        SELECT pg_advisory_xact_lock(
            hashtextextended('personal_food_create:' || $1::text || ':' || lower(btrim($2)), 0)
        )
        "#,
    )
    .bind(user_id)
    .bind(name)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn find_duplicate_personal_foods_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    name: &str,
    exclude_id: Uuid,
    details: &FoodDetails,
) -> Result<Option<DuplicatePersonalFood>, AppError> {
    find_duplicate_personal_foods_excluding_in_tx(tx, user_id, name, &[exclude_id], details).await
}

async fn find_duplicate_personal_foods_excluding_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    name: &str,
    exclude_ids: &[Uuid],
    details: &FoodDetails,
) -> Result<Option<DuplicatePersonalFood>, AppError> {
    let rows = sqlx::query_as::<_, MealTemplateRow>(
        r#"
        SELECT id, user_id, is_official, name, details, source_provider, external_id,
               updated_at, deleted_at
        FROM meal_templates
        WHERE user_id = $1
          AND is_official = FALSE
          AND deleted_at IS NULL
          AND lower(btrim(name)) = lower(btrim($2))
          AND NOT (id = ANY($3))
        ORDER BY id ASC
        "#,
    )
    .bind(user_id)
    .bind(name)
    .bind(exclude_ids)
    .fetch_all(&mut **tx)
    .await?;

    let mut matches = Vec::new();
    for row in rows {
        let food = decode_stored_food_template(row)?;
        if personal_food_matches_identity(&food.details, details) {
            matches.push(food);
        }
    }

    if matches.is_empty() {
        return Ok(None);
    }

    let has_more_candidates = matches.len() > MAX_DUPLICATE_PERSONAL_FOOD_CANDIDATES;
    let candidates = matches
        .into_iter()
        .take(MAX_DUPLICATE_PERSONAL_FOOD_CANDIDATES)
        .map(|food| DuplicatePersonalFoodCandidate {
            food_id: food.id,
            name: food.name,
            brand: normalize_optional_brand(food.details.brand),
            canonical_unit: food.details.canonical_unit,
            nutrition_per100: canonical_nutrition_values(&food.details.nutrition_per100),
            portions: food.details.portions,
        })
        .collect();

    Ok(Some(DuplicatePersonalFood {
        candidates,
        has_more_candidates,
    }))
}

fn food_template_and_baseline_from_row(
    row: MealTemplateRow,
) -> Result<(FoodTemplate, CreateFoodBaselineV1), AppError> {
    let source_provider = row.source_provider.clone();
    let external_id = row.external_id.clone();
    let food = food_template_from_row(row)?;
    let baseline = CreateFoodBaselineV1 {
        name: food.name.clone(),
        details: canonical_food_details(&food.details),
        source_provider,
        external_id,
        updated_at: food.updated_at,
    };
    Ok((food, baseline))
}

fn consumption_from_row(row: MealLogRow) -> Result<Consumption, AppError> {
    let snapshot: NutritionSnapshot = serde_json::from_value(row.nutrition_snapshot)
        .map_err(|error| AppError::Internal(format!("Invalid nutrition snapshot: {error}")))?;
    snapshot.validate().map_err(|error| match error {
        AppError::BadRequest(message) => AppError::Internal(message),
        other => other,
    })?;
    let entry: MealLogEntry = serde_json::from_value(row.entry_snapshot)
        .map_err(|error| AppError::Internal(format!("Invalid meal log entry snapshot: {error}")))?;
    entry
        .validate(row.canonical_quantity)
        .map_err(|error| match error {
            AppError::BadRequest(message) => AppError::Internal(message),
            other => other,
        })?;
    Ok(Consumption {
        id: row.id,
        template_id: row.template_id,
        name: row.name_snapshot,
        snapshot,
        canonical_quantity: row.canonical_quantity,
        entry,
        consumed_at: row.consumed_at,
        updated_at: row.updated_at,
    })
}

fn consumption_and_baseline_from_row(
    row: MealLogRow,
) -> Result<(Consumption, LogFoodBaselineV1), AppError> {
    let source_provider = row.source_provider.clone();
    let external_id = row.external_id.clone();
    let consumption = consumption_from_row(row)?;
    // Deliberately exclude template_id so a live, otherwise unchanged log
    // survives source template hard deletion (ON DELETE SET NULL) and replays
    // with foodId: null.
    let baseline = LogFoodBaselineV1 {
        name_snapshot: consumption.name.clone(),
        nutrition_snapshot: canonical_nutrition_snapshot(&consumption.snapshot),
        canonical_quantity: canonical_f64(consumption.canonical_quantity),
        entry_snapshot: canonical_meal_log_entry(&consumption.entry),
        consumed_at: consumption.consumed_at,
        source_provider,
        external_id,
        updated_at: consumption.updated_at,
    };
    Ok((consumption, baseline))
}

async fn lock_mcp_receipt_key(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    tool: McpToolKind,
    operation_id: Uuid,
) -> Result<(), AppError> {
    // 64-bit hash via hashtextextended; rare collisions between unrelated keys
    // only serialize those two transactions without affecting correctness.
    let key = format!("mcp_receipt:{user_id}:{}:{operation_id}", tool.as_str());
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(key)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn lock_mcp_food_log_auto_key(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    template_id: Uuid,
) -> Result<(), AppError> {
    // 64-bit hash via hashtextextended; rare collisions between unrelated keys
    // only serialize those two transactions without affecting correctness.
    // Keyed by (user_id, template_id) for automatic-time log_food calls so
    // concurrent retries on opposite sides of a minute or midnight boundary
    // serialize deterministically without serializing explicit-time calls at
    // distinct schedules.
    let key = format!("mcp_food_log_auto:{user_id}:{template_id}");
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(key)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn lock_mcp_food_log_slot_key(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    template_id: Uuid,
    consumed_at: i64,
) -> Result<(), AppError> {
    // 64-bit hash via hashtextextended; rare collisions between unrelated keys
    // only serialize those two transactions without affecting correctness.
    // Keyed by (user_id, template_id, consumed_at) so same-minute explicit and
    // automatic calls serialize while distinct explicit schedules run in parallel.
    let key = format!("mcp_food_log_slot:{user_id}:{template_id}:{consumed_at}");
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(key)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn current_epoch_ms_in_tx(tx: &mut Transaction<'_, Postgres>) -> Result<i64, AppError> {
    let now_ms: i64 =
        sqlx::query_scalar("SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint")
            .fetch_one(&mut **tx)
            .await?;
    Ok(now_ms)
}

#[derive(FromRow)]
struct RecentDuplicateMealLogRow {
    id: Uuid,
    template_id: Uuid,
    name_snapshot: String,
    canonical_quantity: f64,
    consumed_at: i64,
    created_at: i64,
    updated_at: i64,
}

async fn validate_confirmed_duplicate_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    confirmed_id: Uuid,
    template_id: Uuid,
    canonical_quantity: f64,
) -> Result<i64, AppError> {
    let confirmed_created_at: Option<i64> = sqlx::query_scalar(
        r#"
        WITH receipt_logs AS (
            SELECT
                r.operation_id AS log_id,
                r.created_at
            FROM mcp_mutation_receipts r
            WHERE r.user_id = $2
              AND r.tool_name = 'log_food'
              AND r.operation_id = $1
            UNION ALL
            SELECT
                (item->>'logId')::uuid AS log_id,
                r.created_at
            FROM mcp_mutation_receipts r
            CROSS JOIN LATERAL jsonb_array_elements(r.target_state->'items') AS item
            WHERE r.user_id = $2
              AND r.tool_name = 'log_meal'
              AND jsonb_typeof(r.target_state->'items') = 'array'
              AND (item->>'logId')::uuid = $1
        )
        SELECT COALESCE(MAX(rl.created_at), 0)::bigint
        FROM meal_logs ml
        LEFT JOIN receipt_logs rl ON rl.log_id = ml.id
        WHERE ml.id = $1
          AND ml.user_id = $2
          AND ml.deleted_at IS NULL
          AND ml.template_id = $3
          AND ABS(ml.canonical_quantity - $4) <= 1e-6
        GROUP BY ml.id
        "#,
    )
    .bind(confirmed_id)
    .bind(user_id)
    .bind(template_id)
    .bind(canonical_quantity)
    .fetch_optional(&mut **tx)
    .await?;

    confirmed_created_at.ok_or_else(|| {
        AppError::Conflict(
            "confirmDuplicateOfLogId does not match an active food log for this user, food, and quantity. Inspect get_daily_log first and retry with the exact existingLogId returned by recentDuplicateMealLog.".into(),
        )
    })
}

/// Checks for a recent MCP-originated duplicate `meal_logs` entry within
/// `RECENT_DUPLICATE_MEAL_LOG_WINDOW_MS` (120 seconds) measured from the immutable
/// `mcp_mutation_receipts.created_at` timestamp (never `meal_logs.updated_at`), so
/// editing an old record never reopens the duplicate window.
///
/// Non-receipt `meal_logs` rows (mobile/dashboard sync, food imports, or pre-receipt
/// legacy writes) have no `mcp_mutation_receipts` row and no immutable `created_at`
/// column on `meal_logs`. They are intentionally excluded from this guard so non-MCP
/// writes are not misclassified as lost-response MCP retries and editing an old
/// non-MCP record never reopens a 120-second block via `updated_at`.
///
/// When `is_automatic_time` is true (`log_food` with omitted `date`/`time`), prior
/// automatic-time MCP logs (`timeIntent.mode = 'omitted'`) match across minute and
/// midnight boundaries; explicit-time logs always require exact `consumed_at` equality.
///
/// When `confirm_duplicate_of_log_id` is `Some(confirmed_id)`, `confirmed_id` is first
/// validated against `(user_id, template_id, canonical_quantity, deleted_at IS NULL)`.
/// Any other recent matching MCP log that already consumed `confirmed_id`
/// (`confirmed_of_log_id = confirmed_id`) or was created strictly after it
/// (`created_at > confirmed_created_at`) still blocks the insert and returns that
/// newer `existing_log_id`, preventing a retried confirmation from creating a 3rd entry
/// even within the same millisecond.
#[allow(clippy::too_many_arguments)]
async fn find_recent_duplicate_meal_log_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    template_id: Uuid,
    consumed_at: i64,
    canonical_quantity: f64,
    is_automatic_time: bool,
    confirm_duplicate_of_log_id: Option<Uuid>,
    now_ms: i64,
    exclude_log_ids: &[Uuid],
) -> Result<Option<RecentDuplicateMealLog>, AppError> {
    let confirmed_created_at = match confirm_duplicate_of_log_id {
        Some(confirmed_id) => {
            validate_confirmed_duplicate_in_tx(
                tx,
                user_id,
                confirmed_id,
                template_id,
                canonical_quantity,
            )
            .await?
        }
        None => 0,
    };

    let row = sqlx::query_as::<_, RecentDuplicateMealLogRow>(
        r#"
        WITH recent_mcp_logs AS (
            SELECT
                r.operation_id AS log_id,
                r.created_at,
                COALESCE(r.request_intent->'timeIntent'->>'mode', 'explicit') AS time_mode,
                NULLIF(r.request_intent->>'confirmDuplicateOfLogId', '')::uuid AS confirmed_of_log_id
            FROM mcp_mutation_receipts r
            WHERE r.user_id = $1
              AND r.tool_name = 'log_food'
              AND r.created_at >= $5 - $6
            UNION ALL
            SELECT
                (item->>'logId')::uuid AS log_id,
                r.created_at,
                'explicit'::text AS time_mode,
                NULLIF(
                    r.request_intent->'items'->((item->>'itemIndex')::int)->>'confirmDuplicateOfLogId',
                    ''
                )::uuid AS confirmed_of_log_id
            FROM mcp_mutation_receipts r
            CROSS JOIN LATERAL jsonb_array_elements(r.target_state->'items') AS item
            WHERE r.user_id = $1
              AND r.tool_name = 'log_meal'
              AND r.created_at >= $5 - $6
              AND jsonb_typeof(r.target_state->'items') = 'array'
        )
        SELECT
            ml.id,
            ml.template_id,
            ml.name_snapshot,
            ml.canonical_quantity,
            ml.consumed_at,
            rml.created_at,
            ml.updated_at
        FROM recent_mcp_logs rml
        JOIN meal_logs ml
          ON ml.id = rml.log_id
         AND ml.user_id = $1
        WHERE ml.deleted_at IS NULL
          AND ml.template_id = $2
          AND ABS(ml.canonical_quantity - $4) <= 1e-6
          AND (
              ml.consumed_at = $3
              OR ($7 AND rml.time_mode = 'omitted')
          )
          AND NOT (ml.id = ANY($8))
          AND (
              $9::uuid IS NULL
              OR (
                  ml.id <> $9::uuid
                  AND (
                      rml.confirmed_of_log_id = $9::uuid
                      OR rml.created_at > $10::bigint
                  )
              )
          )
        ORDER BY rml.created_at DESC, ml.id ASC
        LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(template_id)
    .bind(consumed_at)
    .bind(canonical_quantity)
    .bind(now_ms)
    .bind(RECENT_DUPLICATE_MEAL_LOG_WINDOW_MS)
    .bind(is_automatic_time)
    .bind(exclude_log_ids)
    .bind(confirm_duplicate_of_log_id)
    .bind(confirmed_created_at)
    .fetch_optional(&mut **tx)
    .await?;

    Ok(row.map(|row| RecentDuplicateMealLog {
        existing_log_id: row.id,
        food_id: row.template_id,
        food_name: row.name_snapshot,
        consumed_at: row.consumed_at,
        canonical_quantity: row.canonical_quantity,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }))
}

async fn get_mcp_receipt_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    tool: McpToolKind,
    operation_id: Uuid,
) -> Result<Option<McpMutationReceiptRow>, AppError> {
    Ok(sqlx::query_as::<_, McpMutationReceiptRow>(
        r#"
        SELECT schema_version, request_intent, target_state
        FROM mcp_mutation_receipts
        WHERE user_id = $1 AND tool_name = $2 AND operation_id = $3
        "#,
    )
    .bind(user_id)
    .bind(tool.as_str())
    .bind(operation_id)
    .fetch_optional(&mut **tx)
    .await?)
}

async fn insert_mcp_receipt_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    tool: McpToolKind,
    operation_id: Uuid,
    request_intent: &Value,
    target_state: &Value,
    created_at: Option<i64>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO mcp_mutation_receipts
            (user_id, tool_name, operation_id, schema_version, request_intent, target_state, created_at)
        VALUES (
            $1,
            $2,
            $3,
            $4,
            $5,
            $6,
            COALESCE($7, floor(extract(epoch from clock_timestamp()) * 1000)::bigint)
        )
        "#,
    )
    .bind(user_id)
    .bind(tool.as_str())
    .bind(operation_id)
    .bind(MCP_RECEIPT_SCHEMA_VERSION)
    .bind(request_intent)
    .bind(target_state)
    .bind(created_at)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn current_santiago_datetime_in_tx(
    tx: &mut Transaction<'_, Postgres>,
) -> Result<(String, String), AppError> {
    let result = sqlx::query_as::<_, (String, String)>(
        r#"
        SELECT
            to_char(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santiago', 'YYYY-MM-DD'),
            to_char(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santiago', 'HH24:MI')
        "#,
    )
    .fetch_one(&mut **tx)
    .await?;
    Ok(result)
}

async fn local_datetime_to_epoch_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    date: &str,
    time: &str,
) -> Result<i64, AppError> {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map_err(|_| AppError::BadRequest("date must use YYYY-MM-DD".into()))?;
    chrono::NaiveTime::parse_from_str(time, "%H:%M")
        .map_err(|_| AppError::BadRequest("time must use HH:MM".into()))?;
    let (epoch, round_trip) = sqlx::query_as::<_, (i64, String)>(
        r#"
        SELECT
            floor(extract(epoch from (($1::date + $2::time)
                AT TIME ZONE 'America/Santiago')) * 1000)::bigint,
            to_char(
                ((($1::date + $2::time) AT TIME ZONE 'America/Santiago')
                    AT TIME ZONE 'America/Santiago'),
                'YYYY-MM-DD HH24:MI'
            )
        "#,
    )
    .bind(date)
    .bind(time)
    .fetch_one(&mut **tx)
    .await?;
    if round_trip != format!("{date} {time}") {
        return Err(AppError::BadRequest(
            "The local date/time does not exist in America/Santiago".into(),
        ));
    }
    Ok(epoch)
}

async fn lock_owned_meal_log(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    id: Uuid,
) -> Result<Option<MealLogRow>, AppError> {
    Ok(sqlx::query_as::<_, MealLogRow>(
        r#"
        SELECT id, user_id, template_id, name_snapshot, nutrition_snapshot,
               source_provider, external_id, canonical_quantity, entry_snapshot,
               consumed_at, updated_at, deleted_at
        FROM meal_logs
        WHERE id = $1 AND user_id = $2
        FOR UPDATE
        "#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await?)
}

async fn apply_owned_meal_log_revision(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    mutation: &MealLogMutation,
    current: MealLogRow,
    entry_snapshot: &Value,
) -> Result<Option<MealLogRow>, AppError> {
    if current.updated_at >= mutation.updated_at {
        return Ok(Some(current));
    }
    sqlx::query(
        r#"
        UPDATE meal_logs
        SET canonical_quantity = $3,
            entry_snapshot = $4,
            consumed_at = $5,
            updated_at = $6,
            deleted_at = $7
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(mutation.id)
    .bind(user_id)
    .bind(mutation.canonical_quantity)
    .bind(entry_snapshot)
    .bind(mutation.consumed_at)
    .bind(mutation.updated_at)
    .bind(mutation.deleted_at)
    .execute(&mut **tx)
    .await?;
    Ok(None)
}

async fn get_food_template_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    id: Uuid,
) -> Result<Option<FoodTemplate>, AppError> {
    let row = sqlx::query_as::<_, MealTemplateRow>(
        r#"
        SELECT id, user_id, is_official, name, details, source_provider, external_id,
               updated_at, deleted_at
        FROM meal_templates
        WHERE id = $1
          AND deleted_at IS NULL
          AND (user_id = $2 OR is_official = TRUE)
        FOR SHARE
        "#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await?;
    row.map(food_template_from_row).transpose()
}

async fn get_consumption_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i32,
    id: Uuid,
) -> Result<Option<Consumption>, AppError> {
    let row = sqlx::query_as::<_, MealLogRow>(
        r#"
        SELECT id, user_id, template_id, name_snapshot, nutrition_snapshot,
               source_provider, external_id, canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at
        FROM meal_logs
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await?;
    row.map(consumption_from_row).transpose()
}

fn validate_positive(name: &str, value: f64) -> Result<(), AppError> {
    if !value.is_finite() || value <= 0.0 {
        return Err(AppError::BadRequest(format!(
            "{name} must be a finite number greater than zero"
        )));
    }
    Ok(())
}

pub fn validate_weight_grams(weight_grams: i32) -> Result<(), AppError> {
    if !(1_000..=500_000).contains(&weight_grams) || weight_grams % 100 != 0 {
        return Err(AppError::BadRequest(
            "weight must be between 1.0 and 500.0 kg in 0.1 kg increments".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canonical_unit_serde_rejects_noncanonical_units() {
        assert_eq!(
            serde_json::from_str::<CanonicalUnit>("\"g\"").unwrap(),
            CanonicalUnit::G
        );
        assert_eq!(
            serde_json::from_str::<CanonicalUnit>("\"ml\"").unwrap(),
            CanonicalUnit::Ml
        );
        assert!(serde_json::from_str::<CanonicalUnit>("\"unit\"").is_err());
        assert!(serde_json::from_str::<CanonicalUnit>("\"portion\"").is_err());
    }

    #[test]
    fn weight_grams_are_exact_and_bounded() {
        assert!(validate_weight_grams(1_000).is_ok());
        assert!(validate_weight_grams(72_400).is_ok());
        assert!(validate_weight_grams(500_000).is_ok());
        assert!(validate_weight_grams(900).is_err());
        assert!(validate_weight_grams(72_450).is_err());
        assert!(validate_weight_grams(500_100).is_err());
    }

    #[test]
    fn test_nutrition_values_validation() {
        let valid = NutritionValues {
            calories: 100.0,
            protein: 10.0,
            carbs: 20.0,
            fat: 5.0,
            fiber: Some(2.0),
            sodium_mg: Some(150.0),
            cholesterol_mg: Some(10.0),
            extended_nutrition: Default::default(),
        };
        assert!(valid.validate().is_ok());

        let mut invalid = valid.clone();
        invalid.calories = -1.0;
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.protein = -0.1;
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.carbs = -5.0;
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.fat = -0.01;
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.fiber = Some(-1.0);
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.fiber = Some(f64::NAN);
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.sodium_mg = Some(-10.0);
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.cholesterol_mg = Some(-1.0);
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.calories = f64::NAN;
        assert!(invalid.validate().is_err());

        let mut invalid = valid.clone();
        invalid.protein = f64::INFINITY;
        assert!(invalid.validate().is_err());
    }

    #[test]
    fn canonical_portions_scale_and_snapshot_history() {
        let nutrition = NutritionValues {
            calories: 400.0,
            protein: 30.0,
            carbs: 40.0,
            fat: 12.0,
            fiber: Some(0.0),
            sodium_mg: None,
            cholesterol_mg: None,
            extended_nutrition: BTreeMap::from([("vitaminCMg".into(), 10.0)]),
        };
        let details = FoodDetails {
            schema_version: FOOD_SCHEMA_VERSION,
            canonical_unit: CanonicalUnit::G,
            nutrition_per100: nutrition,
            portions: vec![
                PortionDefinition {
                    id: "bar".into(),
                    name: "barra".into(),
                    portion_quantity: 1.0,
                    canonical_quantity: 30.0,
                },
                PortionDefinition {
                    id: "tbsp".into(),
                    name: "cucharada".into(),
                    portion_quantity: 5.0,
                    canonical_quantity: 30.0,
                },
            ],
            chilean_seals: vec![],
            brand: None,
            category: None,
            typical_time: None,
        };
        details.validate().unwrap();
        let (canonical, entry) = details.entry_for(2.0, Some("bar")).unwrap();
        assert_eq!(canonical, 60.0);
        assert_eq!(
            entry.portion_snapshot.as_ref().unwrap().canonical_quantity,
            30.0
        );
        let (one_spoon, _) = details.entry_for(1.0, Some("tbsp")).unwrap();
        assert_eq!(one_spoon, 6.0);
        let consumption = Consumption {
            id: Uuid::new_v4(),
            template_id: None,
            name: "fixture".into(),
            snapshot: details.snapshot(),
            canonical_quantity: canonical,
            entry,
            consumed_at: 1,
            updated_at: 1,
        };
        let scaled = consumption.scaled_nutrition();
        assert_eq!(scaled.calories, 240.0);
        assert_eq!(scaled.fiber, Some(0.0));
        assert_eq!(scaled.extended_nutrition["vitaminCMg"], 6.0);

        let mut unknown_fiber = consumption;
        unknown_fiber.snapshot.nutrition_per100.fiber = None;
        assert_eq!(unknown_fiber.scaled_nutrition().fiber, None);
    }

    #[test]
    fn test_nutrition_values_serde_deny_unknown() {
        let json_data = serde_json::json!({
            "calories": 100.0,
            "protein": 10.0,
            "carbs": 20.0,
            "fat": 5.0,
            "fiber": 1.0,
            "sodiumMg": 50.0,
            "cholesterolMg": 0.0,
            "extraField": "not_allowed"
        });
        assert!(serde_json::from_value::<NutritionValues>(json_data).is_err());
    }

    #[test]
    fn optional_nutrition_fields_are_omitted_and_missing_fields_deserialize() {
        let nutrition = NutritionValues {
            calories: 100.0,
            protein: 10.0,
            carbs: 20.0,
            fat: 5.0,
            fiber: None,
            sodium_mg: None,
            cholesterol_mg: None,
            extended_nutrition: Default::default(),
        };
        let serialized = serde_json::to_value(&nutrition).unwrap();
        assert!(serialized.get("fiber").is_none());
        assert!(serialized.get("sodiumMg").is_none());
        assert!(serialized.get("cholesterolMg").is_none());

        let deserialized: NutritionValues = serde_json::from_value(json!({
            "calories": 100.0,
            "protein": 10.0,
            "carbs": 20.0,
            "fat": 5.0
        }))
        .unwrap();
        assert_eq!(deserialized.fiber, None);
        assert_eq!(deserialized.sodium_mg, None);
        assert_eq!(deserialized.cholesterol_mg, None);

        let zero: NutritionValues = serde_json::from_value(json!({
            "calories": 100.0,
            "protein": 10.0,
            "carbs": 20.0,
            "fat": 5.0,
            "fiber": 0.0
        }))
        .unwrap();
        assert_eq!(zero.fiber, Some(0.0));
        assert_eq!(serde_json::to_value(&zero).unwrap()["fiber"], json!(0.0));

        let existing_numeric: NutritionValues = serde_json::from_value(json!({
            "calories": 100.0,
            "protein": 10.0,
            "carbs": 20.0,
            "fat": 5.0,
            "fiber": 3.5
        }))
        .unwrap();
        assert_eq!(existing_numeric.fiber, Some(3.5));
    }

    #[tokio::test]
    async fn test_canonical_lax_flow_and_cross_user_isolation() {
        let Ok(database_url) = std::env::var("BALANCE_TEST_DATABASE_URL") else {
            return;
        };
        let pool = PgPool::connect(&database_url).await.unwrap();
        sqlx::query(
            "INSERT INTO users (id, email) VALUES (2, 'bal011-user2@example.invalid') ON CONFLICT (id) DO NOTHING",
        )
        .execute(&pool)
        .await
        .unwrap();
        let datasource = SyncDatasource::new(pool);
        let food_id = Uuid::new_v4();
        let details = FoodDetails {
            schema_version: FOOD_SCHEMA_VERSION,
            canonical_unit: CanonicalUnit::G,
            nutrition_per100: NutritionValues {
                calories: 52.0,
                protein: 0.3,
                carbs: 14.0,
                fat: 0.2,
                fiber: Some(2.4),
                sodium_mg: None,
                cholesterol_mg: None,
                extended_nutrition: Default::default(),
            },
            portions: vec![],
            chilean_seals: vec![],
            brand: None,
            category: Some("fruit".into()),
            typical_time: None,
        };
        let CreatePersonalFoodOutcome::Created(food) = datasource
            .create_personal_food(1, food_id, "Manzana BAL-011", &details)
            .await
            .unwrap()
        else {
            panic!("expected created personal food");
        };
        assert_eq!(food.id, food_id);
        assert!(
            datasource
                .get_food_template(2, food_id)
                .await
                .unwrap()
                .is_none()
        );

        let template_collision = datasource
            .push_meal_template(
                2,
                MealTemplateMutation {
                    id: food_id,
                    name: "Intento ajeno".into(),
                    details: serde_json::to_value(&details).unwrap(),
                    source_provider: None,
                    external_id: None,
                    updated_at: i64::MAX - 1,
                    deleted_at: None,
                },
            )
            .await;
        assert!(matches!(template_collision, Err(AppError::Conflict(_))));

        let consumed_at = datasource
            .local_datetime_to_epoch("2026-08-09", "12:30")
            .await
            .unwrap();
        let log_id = Uuid::new_v4();
        let (log, logged) = datasource
            .create_consumption(1, log_id, food_id, 150.0, None, consumed_at)
            .await
            .unwrap();
        assert!(logged);
        assert_eq!(log.scaled_nutrition().calories, 78.0);
        assert!((log.scaled_nutrition().fiber.unwrap() - 3.6).abs() < 1e-12);
        assert_eq!(
            datasource
                .get_daily_consumptions(1, "2026-08-09")
                .await
                .unwrap()
                .len(),
            1
        );
        assert!(
            datasource
                .get_daily_consumptions(2, "2026-08-09")
                .await
                .unwrap()
                .is_empty()
        );

        let mobile_log_id = Uuid::new_v4();
        assert!(
            datasource
                .push_meal_log(
                    1,
                    MealLogMutation {
                        id: mobile_log_id,
                        template_id: Some(food_id),
                        canonical_quantity: 200.0,
                        entry: MealLogEntry {
                            entered_quantity: 200.0,
                            portion_snapshot: None,
                        },
                        consumed_at: consumed_at + 60_000,
                        updated_at: 1_786_233_600_000,
                        deleted_at: None,
                        copy_source: None,
                    },
                )
                .await
                .unwrap()
                .is_none()
        );
        let mobile_log = datasource
            .get_daily_consumptions(1, "2026-08-09")
            .await
            .unwrap()
            .into_iter()
            .find(|item| item.id == mobile_log_id)
            .unwrap();
        assert_eq!(mobile_log.snapshot, details.snapshot());
        assert_eq!(mobile_log.scaled_nutrition().calories, 104.0);

        let first_date = NaiveDate::from_ymd_opt(2026, 8, 8).unwrap();
        let second_date = NaiveDate::from_ymd_opt(2026, 8, 9).unwrap();
        let (first_weight, first_status) =
            datasource.set_weight(1, first_date, 72_600).await.unwrap();
        assert_eq!(first_status, WeightUpsertStatus::Created);
        assert_eq!(first_weight.weight_grams, 72_600);
        let (_, unchanged) = datasource.set_weight(1, first_date, 72_600).await.unwrap();
        assert_eq!(unchanged, WeightUpsertStatus::Unchanged);
        let (_, updated) = datasource.set_weight(1, first_date, 72_400).await.unwrap();
        assert_eq!(updated, WeightUpsertStatus::Updated);
        datasource.set_weight(1, second_date, 72_100).await.unwrap();
        datasource.set_weight(2, second_date, 99_900).await.unwrap();
        let history = datasource
            .get_weight_history(1, Some(first_date), second_date, 30)
            .await
            .unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].measured_on, first_date);
        assert_eq!(history[1].measured_on, second_date);
        assert_eq!(
            datasource
                .get_weight_history(2, Some(first_date), second_date, 30)
                .await
                .unwrap()
                .len(),
            1
        );

        let (_, already_deleted) = datasource.soft_delete_weight(1, second_date).await.unwrap();
        assert!(!already_deleted);
        let (_, already_deleted) = datasource.soft_delete_weight(1, second_date).await.unwrap();
        assert!(already_deleted);
        assert_eq!(
            datasource
                .get_weight_history(1, Some(first_date), second_date, 30)
                .await
                .unwrap()
                .len(),
            1
        );
        datasource.set_weight(1, second_date, 72_000).await.unwrap();
        assert_eq!(
            datasource
                .get_weight_history(1, Some(first_date), second_date, 30)
                .await
                .unwrap()
                .len(),
            2
        );

        assert!(datasource.weight_tracking_enabled(1).await.unwrap());
        datasource
            .push_user_preference(
                1,
                json!({ "weightTrackingEnabled": false }),
                i64::MAX - 2,
                None,
            )
            .await
            .unwrap();
        assert!(!datasource.weight_tracking_enabled(1).await.unwrap());
    }

    #[test]
    fn food_name_aliases_are_curated_valid_and_unique() {
        assert!(
            (60..=80).contains(&FOOD_NAME_ALIASES.len()),
            "expected 60..=80 alias groups, got {}",
            FOOD_NAME_ALIASES.len()
        );
        assert_eq!(
            FOOD_NAME_ALIASES[0],
            &["pollo", "pollos", "chicken", "chickens"]
        );
        assert_eq!(
            FOOD_NAME_ALIASES[1],
            &["papa", "papas", "patata", "patatas", "potato", "potatoes"]
        );
        assert_eq!(
            FOOD_NAME_ALIASES[2],
            &[
                "palta",
                "paltas",
                "aguacate",
                "aguacates",
                "avocado",
                "avocados",
            ]
        );

        let mut seen = std::collections::HashSet::new();
        for (group_index, group) in FOOD_NAME_ALIASES.iter().enumerate() {
            assert!(
                group.len() >= 2,
                "alias group {group_index} must contain at least 2 terms"
            );
            for &term in *group {
                assert_eq!(
                    term,
                    term.trim(),
                    "alias term {term:?} in group {group_index} must not have surrounding whitespace"
                );
                assert!(
                    !term.contains("  "),
                    "alias term {term:?} in group {group_index} must not contain consecutive spaces"
                );
                assert!(
                    term.bytes()
                        .all(|byte| byte.is_ascii_lowercase() || byte == b' '),
                    "alias term {term:?} in group {group_index} must use only lowercase ASCII letters and single spaces"
                );
                let letter_count = term
                    .bytes()
                    .filter(|byte| byte.is_ascii_lowercase())
                    .count();
                assert!(
                    letter_count >= 3,
                    "alias term {term:?} in group {group_index} must have at least 3 letters"
                );
                assert!(
                    seen.insert(term),
                    "duplicate alias term {term:?} found in group {group_index}"
                );
            }
        }
    }
}

#[cfg(test)]
mod food_search_tests {
    use super::*;
    use crate::connectors::user::{
        cleanup_identity_test_database, isolated_identity_test_database,
    };
    use sqlx::Connection;

    #[tokio::test]
    #[ignore = "requires isolated PostgreSQL 17 and measures the production query plan"]
    async fn food_search_index_plan() {
        let (db, schema) = isolated_identity_test_database()
            .await
            .expect("set BALANCE_TEST_DATABASE_URL to an isolated PostgreSQL 17 database");
        let pool = &db.sync.pool;
        sqlx::raw_sql(
            r#"
            INSERT INTO meal_templates (id, name, details, updated_at, is_official)
            SELECT md5(n::text)::uuid, 'Producto lote ' || n || ' %_',
                   jsonb_build_object('brand', 'Marca lote ' || (n % 1000)), 1, true
            FROM generate_series(1, 50000) AS n;
            INSERT INTO meal_templates (id, name, details, updated_at, is_official)
            VALUES ('00000000-0000-0000-0000-000000000001', 'Quínoa selectiva', '{}', 1, true),
                   ('00000000-0000-0000-0000-000000000002', 'Bebida', '{"brand":"Viñedo singular"}', 1, true),
                   ('00000000-0000-0000-0000-000000000003', 'Chicken fillet', '{}', 1, true);
            "#,
        )
        .execute(pool)
        .await
        .unwrap();
        // Match the state after an index build by draining the bulk insert's GIN pending lists.
        sqlx::query("VACUUM (ANALYZE) meal_templates")
            .execute(pool)
            .await
            .unwrap();

        let mut connection = pool.acquire().await.unwrap();
        let settings: (String, String, String) = sqlx::query_as(
            "SELECT current_setting('plan_cache_mode'), current_setting('enable_seqscan'),
                    current_setting('server_version_num')",
        )
        .fetch_one(&mut *connection)
        .await
        .unwrap();
        assert_eq!(settings.0, "auto");
        assert_eq!(settings.1, "on");
        assert!(settings.2.starts_with("17"), "{settings:?}");

        for source in ["official", "all"] {
            for (literal, expected) in [
                ("quinoa", Some((1, "idx_meal_templates_search_name"))),
                (
                    "vinedo singular",
                    Some((2, "idx_meal_templates_search_brand")),
                ),
                ("pollo", Some((3, "idx_meal_templates_search_name"))),
                ("lote", None),
                ("lo", None),
                ("%_", None),
            ] {
                connection.clear_cached_statements().await.unwrap();
                let query = FoodSearchQuery::new(pool, literal).await.unwrap();
                let rows = query
                    .bind(1, source, 20)
                    .fetch_all(&mut *connection)
                    .await
                    .unwrap();
                if let Some((id, _)) = expected {
                    assert_eq!(
                        rows.iter().map(|row| row.id).collect::<Vec<_>>(),
                        [Uuid::from_u128(id)]
                    );
                } else {
                    assert_eq!(rows.len(), 21);
                }

                let explain: String = sqlx::query_scalar(
                    "SELECT format('EXPLAIN (ANALYZE, BUFFERS) EXECUTE %I(%L, %L, %L, %L, %L, %L)',
                                   name, 1, $2::text, $3::text, $4::text, 21, $5::text)
                     FROM pg_prepared_statements WHERE statement = $1",
                )
                .bind(FOOD_SEARCH_SQL)
                .bind(&query.pattern)
                .bind(source)
                .bind(&query.folded)
                .bind(&query.alias_pattern)
                .fetch_one(&mut *connection)
                .await
                .unwrap();

                for phase in ["initial", "reused"] {
                    if phase == "reused" {
                        for _ in 0..8 {
                            query
                                .bind(1, source, 20)
                                .fetch_all(&mut *connection)
                                .await
                                .unwrap();
                        }
                    }
                    let plan = sqlx::query_scalar::<_, String>(&explain)
                        .persistent(false)
                        .fetch_all(&mut *connection)
                        .await
                        .unwrap()
                        .join("\n");
                    let counts: (i64, i64) = sqlx::query_as(
                        "SELECT custom_plans, generic_plans FROM pg_prepared_statements WHERE statement = $1",
                    )
                    .bind(FOOD_SEARCH_SQL)
                    .fetch_one(&mut *connection)
                    .await
                    .unwrap();
                    println!("{source} {literal:?} {phase} (custom, generic)={counts:?}\n{plan}");
                    if let Some((_, index)) = expected {
                        assert!(plan.contains(index), "{plan}");
                        assert!(
                            !plan
                                .lines()
                                .any(|line| line.contains("Seq Scan")
                                    && line.contains("meal_templates")),
                            "{plan}"
                        );
                    }
                }
            }
        }
        drop(connection);
        cleanup_identity_test_database(&db, &schema).await;
    }
}

#[cfg(test)]
mod copy_tests {
    use super::*;
    use crate::connectors::{
        db::Database,
        user::{cleanup_identity_test_database, isolated_identity_test_database},
    };
    use serde_json::json;

    async fn fixture() -> Option<(Database, String, MealLogRow)> {
        let (db, schema) = isolated_identity_test_database().await?;
        sqlx::query(
            "INSERT INTO users (id, email) VALUES (1, 'copy-first@example.invalid'), (2, 'copy-second@example.invalid')",
        )
        .execute(&db.user.pool)
        .await
        .unwrap();
        let source_id = Uuid::new_v4();
        let snapshot = json!({
            "schemaVersion":2, "canonicalUnit":"g",
            "nutritionPer100":{
                "calories":123.125, "protein":7.25, "carbs":11.5, "fat":3.75,
                "fiber":null, "sodiumMg":0,
                "extendedNutrition":{"ironMg":1.123456789}
            }
        });
        let entry = json!({
            "enteredQuantity":2,
            "portionSnapshot":{
                "portionId":"historical", "name":"Porción histórica",
                "portionQuantity":1, "canonicalQuantity":37.5
            }
        });
        sqlx::query(
            "INSERT INTO meal_logs (id,user_id,template_id,name_snapshot,nutrition_snapshot,canonical_quantity,entry_snapshot,consumed_at,updated_at,source_provider,external_id) VALUES ($1,1,NULL,'Historical food',$2,75,$3,1786233600000,100,'macrofactor','source-row')",
        )
        .bind(source_id)
        .bind(snapshot)
        .bind(entry)
        .execute(&db.user.pool)
        .await
        .unwrap();
        let source = row(&db, source_id).await;
        Some((db, schema, source))
    }

    async fn row(db: &Database, id: Uuid) -> MealLogRow {
        sqlx::query_as(
            "SELECT id,user_id,template_id,name_snapshot,nutrition_snapshot,source_provider,external_id,canonical_quantity,entry_snapshot,consumed_at,updated_at,deleted_at FROM meal_logs WHERE id=$1",
        )
        .bind(id)
        .fetch_one(&db.user.pool)
        .await
        .unwrap()
    }

    fn copy(source: &MealLogRow, id: Uuid, revision: i64) -> MealLogMutation {
        MealLogMutation {
            id,
            template_id: source.template_id,
            canonical_quantity: source.canonical_quantity,
            entry: serde_json::from_value(source.entry_snapshot.clone()).unwrap(),
            consumed_at: source.consumed_at + 86_400_000,
            updated_at: revision,
            deleted_at: None,
            copy_source: Some(MealLogCopyIntent {
                source_id: source.id,
                source_updated_at: source.updated_at,
                name_snapshot: source.name_snapshot.clone(),
                nutrition_snapshot: serde_json::from_value(source.nutrition_snapshot.clone())
                    .unwrap(),
            }),
        }
    }

    #[tokio::test]
    async fn copy_insert_collisions_resolve_owned_lww_in_both_revision_orders() {
        let Some((db, schema, source)) = fixture().await else {
            return;
        };
        for (winner_revision, winner_deleted, incoming_revision, incoming_deleted) in [
            (200, None, 200, None),
            (200, None, 201, Some(201)),
            (201, Some(201), 200, None),
            (200, None, 201, None),
            (201, None, 200, None),
        ] {
            let id = Uuid::new_v4();
            let mut winner_tx = db.user.pool.begin().await.unwrap();
            sqlx::query("INSERT INTO meal_logs(id,user_id,template_id,name_snapshot,nutrition_snapshot,canonical_quantity,entry_snapshot,consumed_at,updated_at,deleted_at) VALUES ($1,1,NULL,$2,$3,75,$4,$5,$6,$7)")
                .bind(id).bind(&source.name_snapshot).bind(&source.nutrition_snapshot)
                .bind(&source.entry_snapshot).bind(source.consumed_at + 86_400_000)
                .bind(winner_revision).bind(winner_deleted)
                .execute(&mut *winner_tx).await.unwrap();
            let search_path = schema.clone();
            let incoming_pool = sqlx::postgres::PgPoolOptions::new()
                .max_connections(1)
                .after_connect(move |connection, _| {
                    let search_path = search_path.clone();
                    Box::pin(async move {
                        sqlx::query("SELECT set_config('search_path',$1,false)")
                            .bind(search_path)
                            .execute(connection)
                            .await?;
                        Ok(())
                    })
                })
                .connect(&std::env::var("BALANCE_TEST_DATABASE_URL").unwrap())
                .await
                .unwrap();
            let incoming_pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
                .fetch_one(&incoming_pool)
                .await
                .unwrap();
            let mut incoming = copy(&source, id, incoming_revision);
            incoming.deleted_at = incoming_deleted;
            if incoming_revision > winner_revision && incoming_deleted.is_none() {
                incoming.canonical_quantity = 150.0;
                incoming.entry.entered_quantity = 4.0;
            }
            let incoming_datasource = SyncDatasource::new(incoming_pool.clone());
            let incoming_task =
                tokio::spawn(async move { incoming_datasource.push_meal_log(1, incoming).await });
            // Hold an actual uncommitted destination insert until the real push
            // waits at its unique index, after its absent-row lookup. No timing
            // sleep or production-only hook substitutes for this SQL barrier.
            tokio::time::timeout(std::time::Duration::from_secs(3), async {
                loop {
                    let waiting: bool = sqlx::query_scalar("SELECT COALESCE(wait_event_type='Lock' AND query LIKE '%INSERT INTO meal_logs%',false) FROM pg_stat_activity WHERE pid=$1")
                        .bind(incoming_pid).fetch_one(&db.user.pool).await.unwrap();
                    if waiting { break; }
                    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                }
            }).await.expect("push must reach the blocked insert collision");
            winner_tx.commit().await.unwrap();
            let result = incoming_task.await.unwrap().unwrap();
            let current = row(&db, id).await;
            if incoming_revision > winner_revision {
                assert!(result.is_none());
                assert_eq!(current.updated_at, incoming_revision);
                assert_eq!(current.deleted_at, incoming_deleted);
                if incoming_deleted.is_none() {
                    assert_eq!(current.canonical_quantity, 150.0);
                }
            } else {
                assert_eq!(result.unwrap().updated_at, winner_revision);
                assert_eq!(current.updated_at, winner_revision);
                assert_eq!(current.deleted_at, winner_deleted);
            }
            assert_eq!(current.nutrition_snapshot, source.nutrition_snapshot);
            incoming_pool.close().await;
        }
        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn copy_preserves_raw_history_and_pending_quantity_portion_time_edits() {
        let Some((db, schema, source)) = fixture().await else {
            return;
        };
        let id = Uuid::new_v4();
        let mut mutation = copy(&source, id, 200);
        mutation.canonical_quantity = 112.5;
        mutation.entry.entered_quantity = 3.0;
        mutation.consumed_at += 3 * 3_600_000;
        let destination_time = mutation.consumed_at;
        assert!(db.sync.push_meal_log(1, mutation).await.unwrap().is_none());
        let created = row(&db, id).await;
        assert_eq!(created.name_snapshot, source.name_snapshot);
        assert_eq!(created.nutrition_snapshot, source.nutrition_snapshot);
        assert!(created.nutrition_snapshot["nutritionPer100"]["fiber"].is_null());
        assert!(
            created.nutrition_snapshot["nutritionPer100"]
                .get("cholesterolMg")
                .is_none()
        );
        assert_eq!(
            created.nutrition_snapshot["nutritionPer100"]["sodiumMg"],
            json!(0)
        );
        assert_eq!(created.template_id, None);
        assert_eq!(created.canonical_quantity, 112.5);
        assert_eq!(created.entry_snapshot["enteredQuantity"], json!(3.0));
        let created_entry: MealLogEntry =
            serde_json::from_value(created.entry_snapshot.clone()).unwrap();
        let mut expected_entry: MealLogEntry =
            serde_json::from_value(source.entry_snapshot.clone()).unwrap();
        expected_entry.entered_quantity = 3.0;
        assert_eq!(created_entry, expected_entry);
        assert_eq!(created.consumed_at, destination_time);
        assert!(created.source_provider.is_none() && created.external_id.is_none());
        assert_eq!(
            serde_json::to_value(row(&db, source.id).await).unwrap(),
            serde_json::to_value(&source).unwrap()
        );

        // A current/deleted template is not the authority for historical food.
        let template = Uuid::new_v4();
        sqlx::query("INSERT INTO meal_templates(id,user_id,name,details,updated_at,deleted_at) VALUES ($1,1,'Changed current template',$2,400,400)")
            .bind(template)
            .bind(json!({"schemaVersion":2,"canonicalUnit":"g","nutritionPer100":{"calories":999,"protein":99,"carbs":99,"fat":99},"portions":[]}))
            .execute(&db.user.pool).await.unwrap();
        sqlx::query("UPDATE meal_logs SET template_id=$2 WHERE id=$1")
            .bind(source.id)
            .bind(template)
            .execute(&db.user.pool)
            .await
            .unwrap();
        let source_with_template = row(&db, source.id).await;
        let second = Uuid::new_v4();
        db.sync
            .push_meal_log(1, copy(&source_with_template, second, 201))
            .await
            .unwrap();
        let second = row(&db, second).await;
        assert_eq!(second.template_id, Some(template));
        assert_eq!(second.nutrition_snapshot, source.nutrition_snapshot);
        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn copy_retry_and_tombstone_keep_identity_after_source_edit_or_delete() {
        let Some((db, schema, source)) = fixture().await else {
            return;
        };
        let id = Uuid::new_v4();
        let mutation = copy(&source, id, 200);
        db.sync.push_meal_log(1, mutation.clone()).await.unwrap();
        sqlx::query("UPDATE meal_logs SET name_snapshot='Changed source',nutrition_snapshot=$2,updated_at=300,deleted_at=300 WHERE id=$1")
            .bind(source.id)
            .bind(json!({"schemaVersion":2,"canonicalUnit":"g","nutritionPer100":{"calories":999,"protein":99,"carbs":99,"fat":99}}))
            .execute(&db.user.pool).await.unwrap();
        // The first ACK was lost; source checks must not reject the saved UUID.
        let retried = db
            .sync
            .push_meal_log(1, mutation.clone())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(retried.id, id);
        assert_eq!(retried.nutrition_snapshot, source.nutrition_snapshot);
        let mut edit = mutation;
        edit.updated_at = 400;
        edit.canonical_quantity = 150.0;
        edit.entry.entered_quantity = 4.0;
        db.sync.push_meal_log(1, edit).await.unwrap();
        assert_eq!(row(&db, id).await.canonical_quantity, 150.0);
        assert_eq!(
            row(&db, id).await.nutrition_snapshot,
            source.nutrition_snapshot
        );

        let cancelled_id = Uuid::new_v4();
        let earlier_create = copy(&source, cancelled_id, 500);
        let mut tombstone = earlier_create.clone();
        tombstone.updated_at = 501;
        tombstone.deleted_at = Some(501);
        tombstone.template_id = Some(Uuid::new_v4());
        tombstone.copy_source.as_mut().unwrap().name_snapshot = "Cancelled payload".into();
        db.sync.push_meal_log(1, tombstone).await.unwrap();
        let cancelled = row(&db, cancelled_id).await;
        assert_eq!(cancelled.deleted_at, Some(501));
        assert_eq!(cancelled.updated_at, 501);
        assert_eq!(cancelled.name_snapshot, "Changed source");
        assert_eq!(cancelled.template_id, None);
        let late = db
            .sync
            .push_meal_log(1, earlier_create)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(late.deleted_at, Some(501));
        assert_eq!(row(&db, cancelled_id).await.deleted_at, Some(501));
        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn copy_rejects_stale_changed_deleted_missing_and_foreign_sources() {
        let Some((db, schema, source)) = fixture().await else {
            return;
        };
        let mut mismatch = copy(&source, Uuid::new_v4(), 200);
        mismatch
            .copy_source
            .as_mut()
            .unwrap()
            .nutrition_snapshot
            .nutrition_per100
            .calories += 1.0;
        assert!(matches!(
            db.sync.push_meal_log(1, mismatch).await,
            Err(AppError::BadRequest(_))
        ));
        let mut stale = copy(&source, Uuid::new_v4(), 201);
        stale.copy_source.as_mut().unwrap().source_updated_at -= 1;
        assert!(matches!(
            db.sync.push_meal_log(1, stale).await,
            Err(AppError::BadRequest(_))
        ));
        // Same source revision is insufficient when authoritative food changed.
        sqlx::query("UPDATE meal_logs SET name_snapshot='Changed at same revision' WHERE id=$1")
            .bind(source.id)
            .execute(&db.user.pool)
            .await
            .unwrap();
        assert!(matches!(
            db.sync
                .push_meal_log(1, copy(&source, Uuid::new_v4(), 202))
                .await,
            Err(AppError::BadRequest(_))
        ));
        sqlx::query("UPDATE meal_logs SET name_snapshot=$2,deleted_at=203 WHERE id=$1")
            .bind(source.id)
            .bind(&source.name_snapshot)
            .execute(&db.user.pool)
            .await
            .unwrap();
        assert!(matches!(
            db.sync
                .push_meal_log(1, copy(&source, Uuid::new_v4(), 203))
                .await,
            Err(AppError::BadRequest(_))
        ));

        let foreign = db
            .sync
            .push_meal_log(2, copy(&source, Uuid::new_v4(), 204))
            .await
            .unwrap_err();
        let mut missing = copy(&source, Uuid::new_v4(), 205);
        missing.copy_source.as_mut().unwrap().source_id = Uuid::new_v4();
        let missing = db.sync.push_meal_log(1, missing).await.unwrap_err();
        assert_eq!(format!("{foreign:?}"), format!("{missing:?}"));
        let mut foreign_tombstone = copy(&source, Uuid::new_v4(), 206);
        foreign_tombstone.deleted_at = Some(206);
        assert!(matches!(
            db.sync.push_meal_log(2, foreign_tombstone).await,
            Err(AppError::BadRequest(_))
        ));
        let own_second_source = Uuid::new_v4();
        sqlx::query("INSERT INTO meal_logs(id,user_id,name_snapshot,nutrition_snapshot,canonical_quantity,entry_snapshot,consumed_at,updated_at) SELECT $2,2,name_snapshot,nutrition_snapshot,canonical_quantity,entry_snapshot,consumed_at,100 FROM meal_logs WHERE id=$1")
            .bind(source.id).bind(own_second_source).execute(&db.user.pool).await.unwrap();
        let second_source = row(&db, own_second_source).await;
        let foreign_destination_before = row(&db, source.id).await;
        assert!(matches!(
            db.sync
                .push_meal_log(2, copy(&second_source, source.id, 400))
                .await,
            Err(AppError::Conflict(_))
        ));
        assert_eq!(
            serde_json::to_value(row(&db, source.id).await).unwrap(),
            serde_json::to_value(foreign_destination_before).unwrap()
        );
        cleanup_identity_test_database(&db, &schema).await;
    }

    #[test]
    fn food_details_and_snapshot_brand_serde_normalization_and_validation() {
        let legacy_details: FoodDetails = serde_json::from_value(json!({
            "schemaVersion": FOOD_SCHEMA_VERSION,
            "canonicalUnit": "g",
            "nutritionPer100": { "calories": 100.0, "protein": 10.0, "carbs": 20.0, "fat": 5.0 },
            "portions": []
        }))
        .unwrap();
        assert_eq!(legacy_details.brand, None);
        legacy_details.validate().unwrap();
        let legacy_json = serde_json::to_value(&legacy_details).unwrap();
        assert!(legacy_json.get("brand").is_none());
        assert_eq!(legacy_details.snapshot().brand, None);

        let trimmed_details: FoodDetails = serde_json::from_value(json!({
            "schemaVersion": FOOD_SCHEMA_VERSION,
            "canonicalUnit": "g",
            "nutritionPer100": { "calories": 100.0, "protein": 10.0, "carbs": 20.0, "fat": 5.0 },
            "portions": [],
            "brand": "  Soprole  "
        }))
        .unwrap();
        assert_eq!(trimmed_details.brand.as_deref(), Some("Soprole"));
        trimmed_details.validate().unwrap();
        assert_eq!(
            serde_json::to_value(&trimmed_details).unwrap()["brand"],
            json!("Soprole")
        );
        let snapshot = trimmed_details.snapshot();
        assert_eq!(snapshot.brand.as_deref(), Some("Soprole"));
        assert_eq!(
            serde_json::to_value(&snapshot).unwrap()["brand"],
            json!("Soprole")
        );

        let blank_details: FoodDetails = serde_json::from_value(json!({
            "schemaVersion": FOOD_SCHEMA_VERSION,
            "canonicalUnit": "g",
            "nutritionPer100": { "calories": 100.0, "protein": 10.0, "carbs": 20.0, "fat": 5.0 },
            "portions": [],
            "brand": "   "
        }))
        .unwrap();
        assert_eq!(blank_details.brand, None);
        assert!(
            serde_json::to_value(&blank_details)
                .unwrap()
                .get("brand")
                .is_none()
        );

        let null_snapshot: NutritionSnapshot = serde_json::from_value(json!({
            "schemaVersion": FOOD_SCHEMA_VERSION,
            "canonicalUnit": "g",
            "nutritionPer100": { "calories": 100.0, "protein": 10.0, "carbs": 20.0, "fat": 5.0 },
            "brand": null
        }))
        .unwrap();
        assert_eq!(null_snapshot.brand, None);
        assert!(
            serde_json::to_value(&null_snapshot)
                .unwrap()
                .get("brand")
                .is_none()
        );

        assert!(
            serde_json::from_value::<FoodDetails>(json!({
                "schemaVersion": FOOD_SCHEMA_VERSION,
                "canonicalUnit": "g",
                "nutritionPer100": { "calories": 100.0, "protein": 10.0, "carbs": 20.0, "fat": 5.0 },
                "portions": [],
                "unknownField": true
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<NutritionSnapshot>(json!({
                "schemaVersion": FOOD_SCHEMA_VERSION,
                "canonicalUnit": "g",
                "nutritionPer100": { "calories": 100.0, "protein": 10.0, "carbs": 20.0, "fat": 5.0 },
                "unknownField": true
            }))
            .is_err()
        );

        let max_brand = "á".repeat(MAX_BRAND_CHARS);
        let mut exact_max_details = legacy_details.clone();
        exact_max_details.brand = Some(format!("  {max_brand}  "));
        exact_max_details.normalize();
        exact_max_details.validate().unwrap();
        assert_eq!(exact_max_details.brand.as_deref(), Some(max_brand.as_str()));

        let mut too_long_details = legacy_details;
        too_long_details.brand = Some("a".repeat(MAX_BRAND_CHARS + 1));
        assert!(matches!(
            too_long_details.validate(),
            Err(AppError::BadRequest(_))
        ));

        let mut too_long_snapshot = null_snapshot;
        too_long_snapshot.brand = Some("a".repeat(MAX_BRAND_CHARS + 1));
        assert!(matches!(
            too_long_snapshot.validate(),
            Err(AppError::BadRequest(_))
        ));
    }

    #[tokio::test]
    async fn mcp_receipt_clock_isolation_and_explicit_vs_omitted_postgres() {
        use crate::connectors::user::NewUser;
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };

        let Some((db, schema)) = isolated_identity_test_database().await else {
            return;
        };
        let user = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "mcp-receipt-clock-user",
                &NewUser {
                    email: "mcp-receipt-clock@example.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();

        let food_id = Uuid::new_v4();
        let details = FoodDetails {
            schema_version: FOOD_SCHEMA_VERSION,
            canonical_unit: CanonicalUnit::G,
            nutrition_per100: NutritionValues {
                calories: 250.0,
                protein: 10.0,
                carbs: 30.0,
                fat: 8.0,
                fiber: Some(4.0),
                sodium_mg: Some(120.0),
                cholesterol_mg: None,
                extended_nutrition: BTreeMap::new(),
            },
            portions: vec![],
            chilean_seals: vec![],
            brand: None,
            category: None,
            typical_time: None,
        };
        let outcome = db
            .sync
            .create_mcp_food(user.id, food_id, "Clock Test Food", &details)
            .await
            .unwrap();
        assert!(matches!(outcome, CreatePersonalFoodOutcome::Created(_)));

        // Initial omitted-time log at 2026-08-10 23:59 Santiago.
        let op_omitted = Uuid::new_v4();
        let initial_calls = Arc::new(AtomicUsize::new(0));
        let initial_calls_clone = Arc::clone(&initial_calls);
        let CreateMcpConsumptionOutcome::Logged(first) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user.id,
                op_omitted,
                food_id,
                100.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(move || {
                    initial_calls_clone.fetch_add(1, Ordering::SeqCst);
                    Ok(("2026-08-10".to_owned(), "23:59".to_owned()))
                })),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged outcome on initial omitted-time log");
        };
        assert_eq!(initial_calls.load(Ordering::SeqCst), 1);

        // Replay across a Santiago minute and day boundary: now resolver MUST NOT be called.
        let replay_calls = Arc::new(AtomicUsize::new(0));
        let replay_calls_clone = Arc::clone(&replay_calls);
        let CreateMcpConsumptionOutcome::AlreadyLogged(replay) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user.id,
                op_omitted,
                food_id,
                100.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(move || {
                    replay_calls_clone.fetch_add(1, Ordering::SeqCst);
                    Ok(("2026-08-11".to_owned(), "00:01".to_owned()))
                })),
                None,
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected AlreadyLogged outcome on replay");
        };
        assert_eq!(replay_calls.load(Ordering::SeqCst), 0);
        assert_eq!(replay.consumed_at, first.consumed_at);
        assert_eq!(replay.updated_at, first.updated_at);

        // Explicit mode matching the exact resolved instant is still a distinct intent -> Conflict.
        let conflict = db
            .sync
            .create_mcp_consumption(
                user.id,
                op_omitted,
                food_id,
                100.0,
                None,
                &LogFoodTimeIntent::Explicit {
                    date: "2026-08-10".into(),
                    time: "23:59".into(),
                },
                None,
            )
            .await;
        assert!(matches!(conflict, Err(AppError::Conflict(_))));

        // Reverse direction: Explicit committed first, Omitted replay -> Conflict.
        let op_explicit = Uuid::new_v4();
        let outcome = db
            .sync
            .create_mcp_consumption(
                user.id,
                op_explicit,
                food_id,
                50.0,
                None,
                &LogFoodTimeIntent::Explicit {
                    date: "2026-08-10".into(),
                    time: "12:00".into(),
                },
                None,
            )
            .await
            .unwrap();
        assert!(matches!(outcome, CreateMcpConsumptionOutcome::Logged(_)));

        let omitted_conflict = db
            .sync
            .create_mcp_consumption(
                user.id,
                op_explicit,
                food_id,
                50.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
            )
            .await;
        assert!(matches!(omitted_conflict, Err(AppError::Conflict(_))));

        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn mcp_receipt_concurrency_and_rollback_postgres() {
        use crate::connectors::user::NewUser;

        let Some((db, schema)) = isolated_identity_test_database().await else {
            return;
        };
        let user = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "mcp-receipt-concurrency-user",
                &NewUser {
                    email: "mcp-receipt-concurrency@example.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();

        let details = FoodDetails {
            schema_version: FOOD_SCHEMA_VERSION,
            canonical_unit: CanonicalUnit::G,
            nutrition_per100: NutritionValues {
                calories: 180.0,
                protein: 12.0,
                carbs: 20.0,
                fat: 5.0,
                fiber: None,
                sodium_mg: None,
                cholesterol_mg: None,
                extended_nutrition: BTreeMap::new(),
            },
            portions: vec![],
            chilean_seals: vec![],
            brand: None,
            category: None,
            typical_time: None,
        };

        // 1. Pre-commit rollback leaves zero orphaned food or receipt, and retry succeeds.
        let rollback_food_id = Uuid::new_v4();
        let err = db
            .sync
            .create_mcp_food_with_fault(user.id, rollback_food_id, "Rollback Food", &details, true)
            .await;
        assert!(matches!(err, Err(AppError::Internal(_))));
        let (food_count, receipt_count): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM meal_templates WHERE id = $1), \
                    (SELECT count(*) FROM mcp_mutation_receipts WHERE operation_id = $1)",
        )
        .bind(rollback_food_id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert_eq!((food_count, receipt_count), (0, 0));

        let CreatePersonalFoodOutcome::Created(food) = db
            .sync
            .create_mcp_food(user.id, rollback_food_id, "Rollback Food", &details)
            .await
            .unwrap()
        else {
            panic!("expected created food after rollback retry");
        };
        assert_eq!(food.id, rollback_food_id);

        // 2. Pre-commit rollback on log_food leaves zero orphaned log or receipt, and retry succeeds.
        let rollback_log_id = Uuid::new_v4();
        let explicit = LogFoodTimeIntent::Explicit {
            date: "2026-08-10".into(),
            time: "14:30".into(),
        };
        let err = db
            .sync
            .create_mcp_consumption_with_hooks(
                user.id,
                rollback_log_id,
                rollback_food_id,
                75.0,
                None,
                &explicit,
                None,
                None,
                None,
                None,
                true,
            )
            .await;
        assert!(matches!(err, Err(AppError::Internal(_))));
        let (log_count, receipt_count): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM meal_logs WHERE id = $1), \
                    (SELECT count(*) FROM mcp_mutation_receipts WHERE operation_id = $1)",
        )
        .bind(rollback_log_id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert_eq!((log_count, receipt_count), (0, 0));

        let CreateMcpConsumptionOutcome::Logged(log) = db
            .sync
            .create_mcp_consumption(
                user.id,
                rollback_log_id,
                rollback_food_id,
                75.0,
                None,
                &explicit,
                None,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged outcome after rollback retry");
        };
        assert_eq!(log.id, rollback_log_id);

        // 3. Concurrent identical create_mcp_food calls over independent connections converge.
        let concurrent_food_id = Uuid::new_v4();
        let (res_a, res_b) = tokio::join!(
            db.sync
                .create_mcp_food(user.id, concurrent_food_id, "Concurrent Food", &details),
            db.sync
                .create_mcp_food(user.id, concurrent_food_id, "Concurrent Food", &details),
        );
        match (res_a.unwrap(), res_b.unwrap()) {
            (
                CreatePersonalFoodOutcome::Created(food_a),
                CreatePersonalFoodOutcome::AlreadyCreated(food_b),
            )
            | (
                CreatePersonalFoodOutcome::AlreadyCreated(food_a),
                CreatePersonalFoodOutcome::Created(food_b),
            ) => {
                assert_eq!(food_a.id, food_b.id);
                assert_eq!(food_a.updated_at, food_b.updated_at);
            }
            other => panic!("expected one Created and one AlreadyCreated, got {other:?}"),
        }

        // 4. Concurrent competing-intent create_mcp_consumption calls: one commits, one conflicts.
        let competing_log_id = Uuid::new_v4();
        let (log_a, log_b) = tokio::join!(
            db.sync.create_mcp_consumption(
                user.id,
                competing_log_id,
                concurrent_food_id,
                100.0,
                None,
                &explicit,
                None,
            ),
            db.sync.create_mcp_consumption(
                user.id,
                competing_log_id,
                concurrent_food_id,
                200.0,
                None,
                &explicit,
                None,
            ),
        );
        match (log_a, log_b) {
            (Ok(CreateMcpConsumptionOutcome::Logged(winner)), Err(AppError::Conflict(_))) => {
                assert_eq!(winner.canonical_quantity, 100.0);
            }
            (Err(AppError::Conflict(_)), Ok(CreateMcpConsumptionOutcome::Logged(winner))) => {
                assert_eq!(winner.canonical_quantity, 200.0);
            }
            other => panic!("expected one winner and one conflict, got {other:?}"),
        }

        // 5. Account deletion cascades to mcp_mutation_receipts.
        sqlx::query("DELETE FROM users WHERE id = $1")
            .bind(user.id)
            .execute(&db.sync.pool)
            .await
            .unwrap();
        let remaining_receipts: i64 =
            sqlx::query_scalar("SELECT count(*) FROM mcp_mutation_receipts WHERE user_id = $1")
                .bind(user.id)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        assert_eq!(remaining_receipts, 0);

        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn bal081_create_food_concurrency() {
        use crate::connectors::user::NewUser;
        use std::time::Duration;
        use tokio::sync::oneshot;

        let Some((db, schema)) = isolated_identity_test_database().await else {
            return;
        };
        let provision = |sub: &str, email: &str| {
            let db_user = db.user.clone();
            let sub = sub.to_owned();
            let email = email.to_owned();
            async move {
                db_user
                    .provision_identity(
                        "https://issuer.example.invalid",
                        &sub,
                        &NewUser {
                            email,
                            name: None,
                            given_name: None,
                            family_name: None,
                            picture: None,
                        },
                    )
                    .await
                    .unwrap()
            }
        };
        let user_a = provision("bal081-user-a", "bal081-a@example.invalid").await;
        let user_b = provision("bal081-user-b", "bal081-b@example.invalid").await;

        let base_details = |brand: Option<&str>, unit: CanonicalUnit| FoodDetails {
            schema_version: FOOD_SCHEMA_VERSION,
            canonical_unit: unit,
            nutrition_per100: NutritionValues {
                calories: 120.0,
                protein: 10.0,
                carbs: 12.0,
                fat: 3.5,
                fiber: None,
                sodium_mg: Some(45.0),
                cholesterol_mg: None,
                extended_nutrition: BTreeMap::new(),
            },
            portions: vec![PortionDefinition {
                id: "pote".into(),
                name: "1 pote".into(),
                portion_quantity: 1.0,
                canonical_quantity: 125.0,
            }],
            chilean_seals: vec!["alto en azúcares".into()],
            brand: brand.map(str::to_owned),
            category: Some("lacteos".into()),
            typical_time: Some("08:30".into()),
        };

        // AC-3: Official and tombstoned rows with identical name/details do NOT block creation.
        let official_id = Uuid::new_v4();
        let tombstoned_id = Uuid::new_v4();
        let initial_details = base_details(Some("  Lácteos Ñuble  "), CanonicalUnit::G);
        let initial_json = serde_json::to_value(&initial_details).unwrap();
        sqlx::query(
            "INSERT INTO meal_templates (id, user_id, is_official, name, details, updated_at, deleted_at) \
             VALUES ($1, NULL, TRUE, 'Yogurt Griego', $2, 1000, NULL), \
                    ($3, $4, FALSE, 'Yogurt Griego', $2, 1000, 1001)",
        )
        .bind(official_id)
        .bind(&initial_json)
        .bind(tombstoned_id)
        .bind(user_a.id)
        .execute(&db.sync.pool)
        .await
        .unwrap();

        // AC-3: Deterministic two-connection contention on the same (user_id, lower(btrim(name)))
        // advisory lock yields one Created winner and one Duplicate pointing to the winner.
        let op_race_a = Uuid::new_v4();
        let op_race_b = Uuid::new_v4();
        let (lock_acquired_tx, lock_acquired_rx) = oneshot::channel::<()>();
        let (release_lock_tx, release_lock_rx) = oneshot::channel::<()>();

        let sync_a = db.sync.clone();
        let details_a = initial_details.clone();
        let task_a = tokio::spawn(async move {
            sync_a
                .create_mcp_food_with_hooks(
                    user_a.id,
                    op_race_a,
                    "  Yogurt Griego  ",
                    &details_a,
                    None,
                    Some(Box::pin(async move {
                        let _ = lock_acquired_tx.send(());
                        let _ = tokio::time::timeout(Duration::from_secs(5), release_lock_rx).await;
                    })),
                    false,
                )
                .await
        });

        tokio::time::timeout(Duration::from_secs(5), lock_acquired_rx)
            .await
            .expect("task A should acquire advisory lock")
            .unwrap();

        let sync_b = db.sync.clone();
        let mut details_b = base_details(Some("lácteos ñuble"), CanonicalUnit::G);
        details_b.portions.clear();
        details_b.chilean_seals.clear();
        details_b.category = Some("otro".into());
        details_b.typical_time = None;
        let task_b = tokio::spawn(async move {
            sync_b
                .create_mcp_food(user_a.id, op_race_b, "yogurt griego", &details_b)
                .await
        });

        // Prove task B is genuinely waiting on PostgreSQL's advisory lock.
        let mut saw_waiting_lock = false;
        for _ in 0..100 {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
            )
            .fetch_one(&db.sync.pool)
            .await
            .unwrap();
            if waiting >= 1 {
                saw_waiting_lock = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            saw_waiting_lock,
            "expected second connection to block on personal_food_create advisory lock"
        );

        let _ = release_lock_tx.send(());
        let outcome_a = task_a.await.unwrap().unwrap();
        let outcome_b = task_b.await.unwrap().unwrap();
        let CreatePersonalFoodOutcome::Created(winner) = outcome_a else {
            panic!("expected task A to win creation, got {outcome_a:?}");
        };
        assert_eq!(winner.id, op_race_a);
        let CreatePersonalFoodOutcome::Duplicate(dup) = outcome_b else {
            panic!("expected task B to see duplicate, got {outcome_b:?}");
        };
        assert!(!dup.has_more_candidates);
        assert_eq!(dup.candidates.len(), 1);
        assert_eq!(dup.candidates[0].food_id, winner.id);
        assert_eq!(dup.candidates[0].brand.as_deref(), Some("Lácteos Ñuble"));
        assert_eq!(dup.candidates[0].portions.len(), 1);

        // Losing operationId must not exist in meal_templates or mcp_mutation_receipts.
        let (loser_foods, loser_receipts): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM meal_templates WHERE id = $1), \
                    (SELECT count(*) FROM mcp_mutation_receipts WHERE operation_id = $1)",
        )
        .bind(op_race_b)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert_eq!((loser_foods, loser_receipts), (0, 0));

        // AC-3: Separate owner receives independent Created for identical food.
        let user_b_food = Uuid::new_v4();
        let outcome_user_b = db
            .sync
            .create_mcp_food(user_b.id, user_b_food, "Yogurt Griego", &initial_details)
            .await
            .unwrap();
        assert!(matches!(
            outcome_user_b,
            CreatePersonalFoodOutcome::Created(ref food) if food.id == user_b_food
        ));

        // AC-1: Exact identity normalization & distinct variant preservation.
        // -0.0 vs 0.0 and metadata-only differences match as Duplicate.
        let mut neg_zero_details = initial_details.clone();
        neg_zero_details.nutrition_per100.calories = 120.0;
        neg_zero_details.brand = Some("LÁCTEOS ÑUBLE".into());
        neg_zero_details.portions.clear();
        let dup_case = db
            .sync
            .create_mcp_food(
                user_a.id,
                Uuid::new_v4(),
                "YOGURT GRIEGO",
                &neg_zero_details,
            )
            .await
            .unwrap();
        assert!(matches!(dup_case, CreatePersonalFoodOutcome::Duplicate(_)));

        // Distinct variants MUST succeed:
        // 1) Different brand, 2) Missing brand vs branded, 3) Different unit (ml vs g),
        // 4) Optional fiber None vs Some(0.0), 5) Extended nutrition absent vs 0.0,
        // 6) Accent difference, 7) Substring difference.
        let mut diff_brand = initial_details.clone();
        diff_brand.brand = Some("Otra Marca".into());
        let mut no_brand = initial_details.clone();
        no_brand.brand = None;
        let diff_unit = base_details(Some("Lácteos Ñuble"), CanonicalUnit::Ml);
        let mut fiber_zero = initial_details.clone();
        fiber_zero.nutrition_per100.fiber = Some(0.0);
        let mut extended_zero = initial_details.clone();
        extended_zero
            .nutrition_per100
            .extended_nutrition
            .insert("ironMg".into(), 0.0);

        for (label, name, variant) in [
            ("diff_brand", "Yogurt Griego", diff_brand),
            ("no_brand", "Yogurt Griego", no_brand),
            ("diff_unit", "Yogurt Griego", diff_unit),
            ("fiber_zero", "Yogurt Griego", fiber_zero),
            ("extended_zero", "Yogurt Griego", extended_zero),
            ("accent", "Yogúrt Griego", initial_details.clone()),
            (
                "substring",
                "Yogurt Griego Natural",
                initial_details.clone(),
            ),
        ] {
            let op_id = Uuid::new_v4();
            let outcome = db
                .sync
                .create_mcp_food(user_a.id, op_id, name, &variant)
                .await
                .unwrap();
            assert!(
                matches!(outcome, CreatePersonalFoodOutcome::Created(ref f) if f.id == op_id),
                "variant {label} should create cleanly, got {outcome:?}"
            );
        }

        // Blank brand ("   ") matches None brand as Duplicate.
        let mut blank_brand = initial_details.clone();
        blank_brand.brand = Some("   ".into());
        let blank_dup = db
            .sync
            .create_mcp_food(user_a.id, Uuid::new_v4(), "Yogurt Griego", &blank_brand)
            .await
            .unwrap();
        assert!(matches!(blank_dup, CreatePersonalFoodOutcome::Duplicate(_)));

        // AC-4: BAL-078 replay & operationId collision precedence even when an active same-name
        // duplicate row exists.
        let replay = db
            .sync
            .create_mcp_food(user_a.id, op_race_a, "Yogurt Griego", &initial_details)
            .await
            .unwrap();
        assert!(matches!(
            replay,
            CreatePersonalFoodOutcome::AlreadyCreated(ref f) if f.id == op_race_a
        ));

        let mut changed = initial_details.clone();
        changed.nutrition_per100.calories = 150.0;
        let changed_replay = db
            .sync
            .create_mcp_food(user_a.id, op_race_a, "Yogurt Griego", &changed)
            .await;
        assert!(matches!(changed_replay, Err(AppError::Conflict(_))));

        // Collisions against foreign, official, deleted, and legacy (no-receipt) IDs return
        // generic AppError::Conflict (never Duplicate).
        let legacy_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO meal_templates (id, user_id, is_official, name, details, updated_at, deleted_at) \
             VALUES ($1, $2, FALSE, 'Otro Alimento Legacy', $3, 1000, NULL)",
        )
        .bind(legacy_id)
        .bind(user_a.id)
        .bind(&initial_json)
        .execute(&db.sync.pool)
        .await
        .unwrap();
        for (label, colliding_id) in [
            ("foreign", user_b_food),
            ("official", official_id),
            ("deleted", tombstoned_id),
            ("legacy", legacy_id),
        ] {
            let err = db
                .sync
                .create_mcp_food(user_a.id, colliding_id, "Yogurt Griego", &initial_details)
                .await;
            assert!(
                matches!(err, Err(AppError::Conflict(_))),
                "collision {label} must return generic Conflict, got {err:?}"
            );
        }

        // AC-5: Legacy multi-match ambiguity (4 rows -> top 3 UUID-ascending, has_more_candidates=true;
        // 2 rows -> 2 items, has_more_candidates=false), preserving existing rows untouched.
        let multi_details = base_details(Some("LegacyBrand"), CanonicalUnit::G);
        let multi_json = serde_json::to_value(&multi_details).unwrap();
        let mut legacy_ids = [
            Uuid::parse_str("00000000-0000-4000-8000-000000000004").unwrap(),
            Uuid::parse_str("00000000-0000-4000-8000-000000000002").unwrap(),
            Uuid::parse_str("00000000-0000-4000-8000-000000000001").unwrap(),
            Uuid::parse_str("00000000-0000-4000-8000-000000000003").unwrap(),
        ];
        for id in legacy_ids {
            sqlx::query(
                "INSERT INTO meal_templates (id, user_id, is_official, name, details, updated_at, deleted_at) \
                 VALUES ($1, $2, FALSE, 'Pan Legacy Multi', $3, 1000, NULL)",
            )
            .bind(id)
            .bind(user_a.id)
            .bind(&multi_json)
            .execute(&db.sync.pool)
            .await
            .unwrap();
        }
        legacy_ids.sort();
        let multi_op = Uuid::new_v4();
        let CreatePersonalFoodOutcome::Duplicate(multi_dup) = db
            .sync
            .create_mcp_food(user_a.id, multi_op, "pan legacy multi", &multi_details)
            .await
            .unwrap()
        else {
            panic!("expected multi-match Duplicate");
        };
        assert!(multi_dup.has_more_candidates);
        assert_eq!(multi_dup.candidates.len(), 3);
        let returned_ids: Vec<Uuid> = multi_dup.candidates.iter().map(|c| c.food_id).collect();
        assert_eq!(returned_ids, legacy_ids[..3]);

        // All 4 legacy rows remain untouched and multi_op was not inserted.
        let multi_count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM meal_templates WHERE user_id = $1 AND name = 'Pan Legacy Multi' AND deleted_at IS NULL",
        )
        .bind(user_a.id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert_eq!(multi_count, 4);

        // AC-5: Malformed in-scope same-name row fails closed with AppError::Internal and no insert.
        let malformed_id = Uuid::new_v4();
        let malformed_op = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO meal_templates (id, user_id, is_official, name, details, updated_at, deleted_at) \
             VALUES ($1, $2, FALSE, 'Corrupt Food', $3, 1000, NULL)",
        )
        .bind(malformed_id)
        .bind(user_a.id)
        .bind(serde_json::json!({
            "schemaVersion": 999,
            "canonicalUnit": "g",
            "nutritionPer100": { "calories": -10.0, "protein": 1.0, "carbs": 1.0, "fat": 1.0 },
            "portions": [],
            "chileanSeals": []
        }))
        .execute(&db.sync.pool)
        .await
        .unwrap();
        let malformed_err = db
            .sync
            .create_mcp_food(user_a.id, malformed_op, "corrupt food", &initial_details)
            .await;
        assert!(
            matches!(malformed_err, Err(AppError::Internal(_))),
            "expected AppError::Internal for malformed stored row, got {malformed_err:?}"
        );
        let malformed_inserted: i64 =
            sqlx::query_scalar("SELECT count(*) FROM meal_templates WHERE id = $1")
                .bind(malformed_op)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        assert_eq!(malformed_inserted, 0);

        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn update_and_soft_delete_personal_food_locking_and_concurrency_postgres() {
        use crate::connectors::user::NewUser;
        use std::time::Duration;
        use tokio::sync::oneshot;

        let Some((db, schema)) = isolated_identity_test_database().await else {
            return;
        };
        let user_a = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "bal103-sync-user-a",
                &NewUser {
                    email: "sync-uf-a@test.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();

        let details = FoodDetails {
            schema_version: FOOD_SCHEMA_VERSION,
            canonical_unit: CanonicalUnit::G,
            nutrition_per100: NutritionValues {
                calories: 200.0,
                protein: 10.0,
                carbs: 20.0,
                fat: 5.0,
                fiber: Some(3.0),
                sodium_mg: None,
                cholesterol_mg: None,
                extended_nutrition: Default::default(),
            },
            portions: vec![],
            chilean_seals: vec![],
            brand: None,
            category: None,
            typical_time: None,
        };

        let existing_id = Uuid::new_v4();
        let CreatePersonalFoodOutcome::Created(created) = db
            .sync
            .create_mcp_food(user_a.id, existing_id, "Original Name", &details)
            .await
            .unwrap()
        else {
            panic!("expected Created");
        };

        // Case-only rename on the same row succeeds.
        let case_renamed = db
            .sync
            .update_personal_food(
                user_a.id,
                existing_id,
                &PersonalFoodPatch {
                    name: Some("original name".into()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(case_renamed.name, "original name");
        assert!(case_renamed.updated_at > created.updated_at);

        // Deterministic two-connection contention: update_personal_food renaming to "Shared Name"
        // holds the per-user advisory lock while create_mcp_food tries to create "Shared Name".
        let (lock_acquired_tx, lock_acquired_rx) = oneshot::channel::<()>();
        let (release_lock_tx, release_lock_rx) = oneshot::channel::<()>();

        let sync_a = db.sync.clone();
        let rename_task = tokio::spawn(async move {
            sync_a
                .update_personal_food_with_hooks(
                    user_a.id,
                    existing_id,
                    &PersonalFoodPatch {
                        name: Some("Shared Name".into()),
                        ..Default::default()
                    },
                    Some(Box::pin(async move {
                        let _ = lock_acquired_tx.send(());
                        let _ = tokio::time::timeout(Duration::from_secs(5), release_lock_rx).await;
                    })),
                )
                .await
        });

        tokio::time::timeout(Duration::from_secs(5), lock_acquired_rx)
            .await
            .expect("rename task should acquire advisory lock")
            .unwrap();

        let sync_b = db.sync.clone();
        let details_b = details.clone();
        let create_op_id = Uuid::new_v4();
        let create_task = tokio::spawn(async move {
            sync_b
                .create_mcp_food(user_a.id, create_op_id, "  shared name  ", &details_b)
                .await
        });

        let mut saw_waiting_lock = false;
        for _ in 0..100 {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
            )
            .fetch_one(&db.sync.pool)
            .await
            .unwrap();
            if waiting >= 1 {
                saw_waiting_lock = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            saw_waiting_lock,
            "expected create_mcp_food to block on advisory lock held by update_personal_food"
        );

        let _ = release_lock_tx.send(());
        let renamed = rename_task.await.unwrap().unwrap();
        assert_eq!(renamed.name, "Shared Name");
        let create_outcome = create_task.await.unwrap().unwrap();
        assert!(
            matches!(create_outcome, CreatePersonalFoodOutcome::Duplicate(_)),
            "expected concurrent create_mcp_food to see Duplicate after rename committed, got {create_outcome:?}"
        );

        // Monotonic updated_at even when stored updated_at is in the far future.
        let future_ts = i64::MAX / 4;
        sqlx::query("UPDATE meal_templates SET updated_at = $1 WHERE id = $2")
            .bind(future_ts)
            .bind(existing_id)
            .execute(&db.sync.pool)
            .await
            .unwrap();
        let updated_future = db
            .sync
            .update_personal_food(
                user_a.id,
                existing_id,
                &PersonalFoodPatch {
                    calories: Some(250.0),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(updated_future.updated_at, future_ts + 1);

        let (deleted_ts, already_deleted) = db
            .sync
            .soft_delete_personal_food(user_a.id, existing_id)
            .await
            .unwrap();
        assert!(!already_deleted);
        assert_eq!(deleted_ts, future_ts + 2);

        // soft_delete_personal_food succeeds even when stored details JSON is malformed.
        let malformed_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO meal_templates (id, user_id, is_official, name, details, updated_at, deleted_at) \
             VALUES ($1, $2, FALSE, 'Broken JSON Food', $3, 5000, NULL)",
        )
        .bind(malformed_id)
        .bind(user_a.id)
        .bind(serde_json::json!({ "broken": true }))
        .execute(&db.sync.pool)
        .await
        .unwrap();
        let (broken_ts, broken_already) = db
            .sync
            .soft_delete_personal_food(user_a.id, malformed_id)
            .await
            .unwrap();
        assert!(!broken_already);
        assert!(broken_ts > 5000);
        let (broken_ts_2, broken_already_2) = db
            .sync
            .soft_delete_personal_food(user_a.id, malformed_id)
            .await
            .unwrap();
        assert!(broken_already_2);
        assert_eq!(broken_ts_2, broken_ts);

        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn batch_delete_food_log_datasource_postgres() {
        use crate::connectors::user::NewUser;
        use std::time::Duration;
        use tokio::sync::oneshot;

        let Some((db, schema)) = isolated_identity_test_database().await else {
            return;
        };

        let user_a = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "bal104-sync-user-a",
                &NewUser {
                    email: "sync-bdfl-a@test.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();
        let user_b = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "bal104-sync-user-b",
                &NewUser {
                    email: "sync-bdfl-b@test.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();

        // Defensive validation rejects empty, > 30, and duplicate IDs.
        assert!(matches!(
            db.sync.batch_soft_delete_consumptions(user_a.id, &[]).await,
            Err(AppError::BadRequest(_))
        ));
        let too_many: Vec<Uuid> = (0..=MAX_BATCH_DELETE_FOOD_LOG_IDS)
            .map(|_| Uuid::new_v4())
            .collect();
        assert!(matches!(
            db.sync
                .batch_soft_delete_consumptions(user_a.id, &too_many)
                .await,
            Err(AppError::BadRequest(_))
        ));
        let dup_id = Uuid::new_v4();
        assert!(matches!(
            db.sync
                .batch_soft_delete_consumptions(user_a.id, &[dup_id, dup_id])
                .await,
            Err(AppError::BadRequest(_))
        ));

        let insert_log = |pool: PgPool,
                          id: Uuid,
                          user_id: i32,
                          updated_at: i64,
                          deleted_at: Option<i64>,
                          broken_json: bool| async move {
            let nutrition = if broken_json {
                serde_json::json!({ "broken": true })
            } else {
                serde_json::json!({
                    "calories": 100.0,
                    "protein": 5.0,
                    "carbs": 10.0,
                    "fat": 2.0
                })
            };
            let entry = if broken_json {
                serde_json::json!({ "invalidEntry": 123 })
            } else {
                serde_json::json!({
                    "mode": "canonical",
                    "canonicalUnit": "g"
                })
            };
            sqlx::query(
                "INSERT INTO meal_logs (id, user_id, template_id, name_snapshot, nutrition_snapshot, canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at) \
                 VALUES ($1, $2, NULL, 'Test Log', $3, 100.0, $4, 1700000000000, $5, $6)",
            )
            .bind(id)
            .bind(user_id)
            .bind(nutrition)
            .bind(entry)
            .bind(updated_at)
            .bind(deleted_at)
            .execute(&pool)
            .await
            .unwrap();
        };

        // 1-item boundary.
        let single_id = Uuid::new_v4();
        insert_log(
            db.sync.pool.clone(),
            single_id,
            user_a.id,
            1000,
            None,
            false,
        )
        .await;
        let single_res = db
            .sync
            .batch_soft_delete_consumptions(user_a.id, &[single_id])
            .await
            .unwrap();
        assert_eq!(single_res.deleted_count, 1);
        assert_eq!(single_res.already_deleted_count, 0);
        assert_eq!(single_res.results.len(), 1);
        assert_eq!(single_res.results[0].log_id, single_id);
        assert_eq!(
            single_res.results[0].status,
            BatchDeleteFoodLogStatus::Deleted
        );
        assert!(single_res.results[0].updated_at > 1000);

        // Mixed active (including future-dated and malformed historical JSON) + already-deleted row.
        let active_normal = Uuid::new_v4();
        let active_future = Uuid::new_v4();
        let active_broken = Uuid::new_v4();
        let pre_tombstoned = Uuid::new_v4();
        let future_ts = i64::MAX / 4;
        let checkpoint_before = 5_000_i64;
        insert_log(
            db.sync.pool.clone(),
            active_normal,
            user_a.id,
            checkpoint_before,
            None,
            false,
        )
        .await;
        insert_log(
            db.sync.pool.clone(),
            active_future,
            user_a.id,
            future_ts,
            None,
            false,
        )
        .await;
        insert_log(
            db.sync.pool.clone(),
            active_broken,
            user_a.id,
            checkpoint_before,
            None,
            true,
        )
        .await;
        insert_log(
            db.sync.pool.clone(),
            pre_tombstoned,
            user_a.id,
            4200,
            Some(4200),
            false,
        )
        .await;

        let request_order = vec![active_broken, pre_tombstoned, active_future, active_normal];
        let mixed = db
            .sync
            .batch_soft_delete_consumptions(user_a.id, &request_order)
            .await
            .unwrap();
        assert_eq!(mixed.deleted_count, 3);
        assert_eq!(mixed.already_deleted_count, 1);
        let returned_ids: Vec<Uuid> = mixed.results.iter().map(|r| r.log_id).collect();
        assert_eq!(returned_ids, request_order);
        assert_eq!(mixed.results[0].status, BatchDeleteFoodLogStatus::Deleted);
        assert!(mixed.results[0].updated_at > checkpoint_before);
        assert_eq!(
            mixed.results[1].status,
            BatchDeleteFoodLogStatus::AlreadyDeleted
        );
        assert_eq!(mixed.results[1].updated_at, 4200);
        assert_eq!(mixed.results[2].status, BatchDeleteFoodLogStatus::Deleted);
        assert_eq!(mixed.results[2].updated_at, future_ts + 1);
        assert_eq!(mixed.results[3].status, BatchDeleteFoodLogStatus::Deleted);
        assert!(mixed.results[3].updated_at > checkpoint_before);

        // Verify deleted_at == updated_at on active rows and unchanged on already-deleted row.
        for item in &mixed.results {
            let (u_at, d_at): (i64, Option<i64>) =
                sqlx::query_as("SELECT updated_at, deleted_at FROM meal_logs WHERE id = $1")
                    .bind(item.log_id)
                    .fetch_one(&db.sync.pool)
                    .await
                    .unwrap();
            assert_eq!(u_at, item.updated_at);
            assert_eq!(d_at, Some(item.updated_at));
        }

        // Sync visibility via pull_meal_logs from checkpoint_before includes all newly deleted rows.
        let pulled = db
            .sync
            .pull_meal_logs(user_a.id, checkpoint_before, None, 50)
            .await
            .unwrap();
        for id in [active_normal, active_future, active_broken] {
            let row = pulled
                .iter()
                .find(|r| r.id == id)
                .expect("deleted row must be pulled");
            assert_eq!(row.deleted_at, Some(row.updated_at));
        }

        // Idempotent replay returns all alreadyDeleted with identical updated_at.
        let replay = db
            .sync
            .batch_soft_delete_consumptions(user_a.id, &request_order)
            .await
            .unwrap();
        assert_eq!(replay.deleted_count, 0);
        assert_eq!(replay.already_deleted_count, 4);
        for (before, after) in mixed.results.iter().zip(replay.results.iter()) {
            assert_eq!(after.log_id, before.log_id);
            assert_eq!(after.status, BatchDeleteFoodLogStatus::AlreadyDeleted);
            assert_eq!(after.updated_at, before.updated_at);
        }

        // Missing ID or foreign-user ID mixed with valid active ID rolls back atomically with identical generic NotFound.
        let untouched_a = Uuid::new_v4();
        let foreign_b = Uuid::new_v4();
        let missing_id = Uuid::new_v4();
        insert_log(
            db.sync.pool.clone(),
            untouched_a,
            user_a.id,
            6000,
            None,
            false,
        )
        .await;
        insert_log(
            db.sync.pool.clone(),
            foreign_b,
            user_b.id,
            6000,
            None,
            false,
        )
        .await;

        let err_missing = db
            .sync
            .batch_soft_delete_consumptions(user_a.id, &[untouched_a, missing_id])
            .await
            .unwrap_err();
        let err_foreign = db
            .sync
            .batch_soft_delete_consumptions(user_a.id, &[untouched_a, foreign_b])
            .await
            .unwrap_err();
        match (&err_missing, &err_foreign) {
            (AppError::NotFound(m1), AppError::NotFound(m2)) => {
                assert_eq!(m1, "Consumption not found");
                assert_eq!(m1, m2);
            }
            other => panic!("expected identical NotFound errors, got {other:?}"),
        }
        let (u_a, d_a): (i64, Option<i64>) =
            sqlx::query_as("SELECT updated_at, deleted_at FROM meal_logs WHERE id = $1")
                .bind(untouched_a)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        assert_eq!(u_a, 6000);
        assert_eq!(d_a, None);
        let (u_b, d_b): (i64, Option<i64>) =
            sqlx::query_as("SELECT updated_at, deleted_at FROM meal_logs WHERE id = $1")
                .bind(foreign_b)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        assert_eq!(u_b, 6000);
        assert_eq!(d_b, None);

        // 30-item boundary.
        let mut thirty_ids = Vec::with_capacity(MAX_BATCH_DELETE_FOOD_LOG_IDS);
        for _ in 0..MAX_BATCH_DELETE_FOOD_LOG_IDS {
            let id = Uuid::new_v4();
            insert_log(db.sync.pool.clone(), id, user_a.id, 7000, None, false).await;
            thirty_ids.push(id);
        }
        let thirty_res = db
            .sync
            .batch_soft_delete_consumptions(user_a.id, &thirty_ids)
            .await
            .unwrap();
        assert_eq!(thirty_res.deleted_count, MAX_BATCH_DELETE_FOOD_LOG_IDS);
        assert_eq!(thirty_res.already_deleted_count, 0);
        assert_eq!(
            thirty_res
                .results
                .iter()
                .map(|r| r.log_id)
                .collect::<Vec<_>>(),
            thirty_ids
        );

        // Deterministic overlapping concurrent batches with opposite input orders: no deadlock,
        // and the waiting batch observes the committed tombstones under its row locks.
        let mut overlap = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
        overlap.sort_unstable();
        let [id_low, id_mid, id_high] = overlap;
        for id in overlap {
            insert_log(db.sync.pool.clone(), id, user_a.id, 8000, None, false).await;
        }

        let (locked_tx, locked_rx) = oneshot::channel::<()>();
        let (release_tx, release_rx) = oneshot::channel::<()>();

        let sync_1 = db.sync.clone();
        let task_1 = tokio::spawn(async move {
            sync_1
                .batch_soft_delete_consumptions_with_hook(
                    user_a.id,
                    &[id_mid, id_low],
                    Some(Box::pin(async move {
                        let _ = locked_tx.send(());
                        let _ = tokio::time::timeout(Duration::from_secs(5), release_rx).await;
                    })),
                )
                .await
        });

        tokio::time::timeout(Duration::from_secs(5), locked_rx)
            .await
            .expect("first batch should acquire row locks")
            .unwrap();

        let sync_2 = db.sync.clone();
        let task_2 = tokio::spawn(async move {
            sync_2
                .batch_soft_delete_consumptions(user_a.id, &[id_high, id_mid, id_low])
                .await
        });

        // Wait briefly so task_2 blocks on the row lock held by task_1, then release task_1.
        tokio::time::sleep(Duration::from_millis(80)).await;
        let _ = release_tx.send(());

        let res_1 = tokio::time::timeout(Duration::from_secs(5), task_1)
            .await
            .expect("task_1 should finish without deadlock")
            .unwrap()
            .unwrap();
        let res_2 = tokio::time::timeout(Duration::from_secs(5), task_2)
            .await
            .expect("task_2 should finish without deadlock")
            .unwrap()
            .unwrap();

        assert_eq!(res_1.deleted_count, 2);
        assert_eq!(res_1.already_deleted_count, 0);
        assert_eq!(res_2.deleted_count, 1);
        assert_eq!(res_2.already_deleted_count, 2);
        assert_eq!(res_2.results[0].log_id, id_high);
        assert_eq!(res_2.results[0].status, BatchDeleteFoodLogStatus::Deleted);
        assert_eq!(res_2.results[1].log_id, id_mid);
        assert_eq!(
            res_2.results[1].status,
            BatchDeleteFoodLogStatus::AlreadyDeleted
        );
        assert_eq!(res_2.results[2].log_id, id_low);
        assert_eq!(
            res_2.results[2].status,
            BatchDeleteFoodLogStatus::AlreadyDeleted
        );

        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn log_mcp_meal_datasource_postgres() {
        use crate::connectors::user::{
            NewUser, cleanup_identity_test_database, isolated_identity_test_database,
        };
        use tokio::sync::oneshot;
        use tokio::time::Duration;

        let Some((db, schema)) = isolated_identity_test_database().await else {
            return;
        };

        let user_a = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "bal082-sync-user-a",
                &NewUser {
                    email: "bal082-sync-a@test.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();
        let user_b = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "bal082-sync-user-b",
                &NewUser {
                    email: "bal082-sync-b@test.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();

        let make_details =
            |calories: f64, brand: Option<&str>, portions: Vec<PortionDefinition>| FoodDetails {
                schema_version: FOOD_SCHEMA_VERSION,
                canonical_unit: CanonicalUnit::G,
                nutrition_per100: NutritionValues {
                    calories,
                    protein: 10.0,
                    carbs: 20.0,
                    fat: 5.0,
                    fiber: Some(2.0),
                    sodium_mg: Some(120.0),
                    cholesterol_mg: None,
                    extended_nutrition: Default::default(),
                },
                portions,
                chilean_seals: vec![],
                brand: brand.map(str::to_owned),
                category: Some("Desayuno".into()),
                typical_time: None,
            };

        // Seed existing personal food for user A, foreign private food for user B, and soft-deleted food for user A.
        let existing_id = Uuid::new_v4();
        let existing_details = make_details(
            150.0,
            Some("Marca Base"),
            vec![PortionDefinition {
                id: "taza".into(),
                name: "Taza".into(),
                portion_quantity: 1.0,
                canonical_quantity: 80.0,
            }],
        );
        db.sync
            .create_mcp_food(user_a.id, existing_id, "Avena Base", &existing_details)
            .await
            .unwrap();

        let foreign_food_id = Uuid::new_v4();
        db.sync
            .create_mcp_food(
                user_b.id,
                foreign_food_id,
                "Privado B",
                &make_details(100.0, None, vec![]),
            )
            .await
            .unwrap();

        let deleted_food_id = Uuid::new_v4();
        db.sync
            .create_mcp_food(
                user_a.id,
                deleted_food_id,
                "Eliminado A",
                &make_details(90.0, None, vec![]),
            )
            .await
            .unwrap();
        db.sync
            .soft_delete_personal_food(user_a.id, deleted_food_id)
            .await
            .unwrap();

        // AC-2: Mixed meal (2 new personal foods + 1 existing food + repeated existing foodId) commits atomically.
        let op_mixed = Uuid::new_v4();
        let new_food_1 = make_details(
            240.0,
            Some("  Marca Pan  "),
            vec![PortionDefinition {
                id: "rebanada".into(),
                name: "Rebanada".into(),
                portion_quantity: 1.0,
                canonical_quantity: 35.0,
            }],
        );
        let new_food_2 = make_details(160.0, Some("Marca Queso"), vec![]);
        let mixed_items = vec![
            LogMealItemInput::New {
                name: "  Pan Integral Casero ".into(),
                details: new_food_1.clone(),
                quantity: 2.0,
                portion_id: Some("rebanada".into()),
            },
            LogMealItemInput::Existing {
                food_id: existing_id,
                quantity: 1.5,
                portion_id: Some("taza".into()),
                confirm_duplicate_of_log_id: None,
            },
            LogMealItemInput::New {
                name: "Queso Fresco".into(),
                details: new_food_2.clone(),
                quantity: 50.0,
                portion_id: None,
            },
            LogMealItemInput::Existing {
                food_id: existing_id,
                quantity: 40.0,
                portion_id: None,
                confirm_duplicate_of_log_id: None,
            },
        ];

        let outcome = db
            .sync
            .log_mcp_meal(user_a.id, op_mixed, "2026-04-16", "08:30", &mixed_items)
            .await
            .unwrap();
        assert!(outcome.committed_fresh);
        assert!(outcome.created_any_food);
        assert_eq!(outcome.result.operation_id, op_mixed);
        assert_eq!(outcome.result.items.len(), 4);
        assert_eq!(outcome.result.items[0].item_index, 0);
        assert!(outcome.result.items[0].created_food);
        assert_eq!(outcome.result.items[1].item_index, 1);
        assert_eq!(outcome.result.items[1].food_id, existing_id);
        assert!(!outcome.result.items[1].created_food);
        assert_eq!(outcome.result.items[2].item_index, 2);
        assert!(outcome.result.items[2].created_food);
        assert_eq!(outcome.result.items[3].item_index, 3);
        assert_eq!(outcome.result.items[3].food_id, existing_id);
        assert!(!outcome.result.items[3].created_food);
        assert_ne!(
            outcome.result.items[1].log_id,
            outcome.result.items[3].log_id
        );

        // Verify diary & sync visibility, shared timestamp, brand preservation, and canonical portions.
        let daily = db
            .sync
            .get_daily_consumptions(user_a.id, "2026-04-16")
            .await
            .unwrap();
        assert_eq!(daily.len(), 4);
        for row in &daily {
            assert_eq!(row.consumed_at, outcome.result.consumed_at);
        }
        let pan_log = daily
            .iter()
            .find(|c| c.id == outcome.result.items[0].log_id)
            .unwrap();
        assert_eq!(pan_log.name, "Pan Integral Casero");
        assert_eq!(pan_log.snapshot.brand.as_deref(), Some("Marca Pan"));
        assert!((pan_log.canonical_quantity - 70.0).abs() < 1e-9);
        assert_eq!(
            pan_log
                .entry
                .portion_snapshot
                .as_ref()
                .unwrap()
                .portion_id
                .as_deref(),
            Some("rebanada")
        );
        let synced_templates = db
            .sync
            .pull_meal_templates(user_a.id, 0, None, 100)
            .await
            .unwrap();
        assert!(
            synced_templates
                .iter()
                .any(|t| t.id == outcome.result.items[0].food_id)
        );
        assert!(
            synced_templates
                .iter()
                .any(|t| t.id == outcome.result.items[2].food_id)
        );

        // AC-4: Replay after lost response returns identical result without duplicating rows.
        let replay = db
            .sync
            .log_mcp_meal(user_a.id, op_mixed, "2026-04-16", "08:30", &mixed_items)
            .await
            .unwrap();
        assert!(!replay.committed_fresh);
        assert!(!replay.created_any_food);
        assert_eq!(replay.result, outcome.result);
        assert_eq!(
            db.sync
                .get_daily_consumptions(user_a.id, "2026-04-16")
                .await
                .unwrap()
                .len(),
            4
        );

        // AC-4: Conflict on changed quantity, changed item order, or changed time.
        let mut changed_qty = mixed_items.clone();
        if let LogMealItemInput::Existing { quantity, .. } = &mut changed_qty[1] {
            *quantity = 2.0;
        }
        assert!(matches!(
            db.sync
                .log_mcp_meal(user_a.id, op_mixed, "2026-04-16", "08:30", &changed_qty)
                .await,
            Err(LogMealError::Conflict {
                item_index: None,
                ..
            })
        ));
        let mut swapped_order = mixed_items.clone();
        swapped_order.swap(0, 1);
        assert!(matches!(
            db.sync
                .log_mcp_meal(user_a.id, op_mixed, "2026-04-16", "08:30", &swapped_order)
                .await,
            Err(LogMealError::Conflict {
                item_index: None,
                ..
            })
        ));
        assert!(matches!(
            db.sync
                .log_mcp_meal(user_a.id, op_mixed, "2026-04-16", "08:31", &mixed_items)
                .await,
            Err(LogMealError::Conflict {
                item_index: None,
                ..
            })
        ));

        // AC-4: Replay still returns historical committed result even after later edits and tombstones.
        db.sync
            .soft_delete_consumption(user_a.id, outcome.result.items[0].log_id)
            .await
            .unwrap();
        db.sync
            .soft_delete_personal_food(user_a.id, outcome.result.items[0].food_id)
            .await
            .unwrap();
        let replay_after_tombstone = db
            .sync
            .log_mcp_meal(user_a.id, op_mixed, "2026-04-16", "08:30", &mixed_items)
            .await
            .unwrap();
        assert!(!replay_after_tombstone.committed_fresh);
        assert_eq!(replay_after_tombstone.result, outcome.result);

        // AC-4: User scoping — user B can reuse the exact same operationId independently.
        let user_b_outcome = db
            .sync
            .log_mcp_meal(
                user_b.id,
                op_mixed,
                "2026-04-16",
                "08:30",
                &[LogMealItemInput::Existing {
                    food_id: foreign_food_id,
                    quantity: 50.0,
                    portion_id: None,
                    confirm_duplicate_of_log_id: None,
                }],
            )
            .await
            .unwrap();
        assert!(user_b_outcome.committed_fresh);
        assert_eq!(user_b_outcome.result.items[0].food_id, foreign_food_id);

        // AC-4: Distinct operationIds can log the same existing-food meal independently at distinct times.
        let existing_only = vec![LogMealItemInput::Existing {
            food_id: existing_id,
            quantity: 100.0,
            portion_id: None,
            confirm_duplicate_of_log_id: None,
        }];
        let first_existing = db
            .sync
            .log_mcp_meal(
                user_a.id,
                Uuid::new_v4(),
                "2026-04-17",
                "09:00",
                &existing_only,
            )
            .await
            .unwrap();
        let second_existing = db
            .sync
            .log_mcp_meal(
                user_a.id,
                Uuid::new_v4(),
                "2026-04-17",
                "09:05",
                &existing_only,
            )
            .await
            .unwrap();
        assert!(first_existing.committed_fresh && !first_existing.created_any_food);
        assert!(second_existing.committed_fresh && !second_existing.created_any_food);
        assert_ne!(
            first_existing.result.items[0].log_id,
            second_existing.result.items[0].log_id
        );

        // AC-4: Concurrent identical operationId converges to 1 fresh commit + 1 replay.
        let concurrent_op = Uuid::new_v4();
        let (c1, c2) = tokio::join!(
            db.sync.log_mcp_meal(
                user_a.id,
                concurrent_op,
                "2026-04-17",
                "10:00",
                &existing_only,
            ),
            db.sync.log_mcp_meal(
                user_a.id,
                concurrent_op,
                "2026-04-17",
                "10:00",
                &existing_only,
            )
        );
        let c1 = c1.unwrap();
        let c2 = c2.unwrap();
        assert_eq!(c1.result, c2.result);
        assert_ne!(c1.committed_fresh, c2.committed_fresh);

        // AC-3: Late failure rolls back earlier inserts (0 templates, 0 logs, 0 receipts).
        let templates_before: i64 =
            sqlx::query_scalar("SELECT count(*) FROM meal_templates WHERE user_id = $1")
                .bind(user_a.id)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        let logs_before: i64 =
            sqlx::query_scalar("SELECT count(*) FROM meal_logs WHERE user_id = $1")
                .bind(user_a.id)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        let receipts_before: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM mcp_mutation_receipts WHERE user_id = $1 AND tool_name = 'log_meal'",
        )
        .bind(user_a.id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();

        let rollback_op = Uuid::new_v4();
        let late_fail_items = vec![
            LogMealItemInput::New {
                name: "Rollback Temp Food".into(),
                details: make_details(111.0, None, vec![]),
                quantity: 100.0,
                portion_id: None,
            },
            LogMealItemInput::Existing {
                food_id: existing_id,
                quantity: 1.0,
                portion_id: Some("nonexistent-portion".into()),
                confirm_duplicate_of_log_id: None,
            },
        ];
        assert!(matches!(
            db.sync
                .log_mcp_meal(
                    user_a.id,
                    rollback_op,
                    "2026-04-18",
                    "12:00",
                    &late_fail_items
                )
                .await,
            Err(LogMealError::BadRequest {
                item_index: Some(1),
                ..
            })
        ));

        // Also test fail_before_commit hook after all inserts + receipt insert.
        let fault_op = Uuid::new_v4();
        assert!(matches!(
            db.sync
                .log_mcp_meal_with_hooks(
                    user_a.id,
                    fault_op,
                    "2026-04-18",
                    "12:00",
                    &[LogMealItemInput::New {
                        name: "Fault Hook Food".into(),
                        details: make_details(123.0, None, vec![]),
                        quantity: 100.0,
                        portion_id: None,
                    }],
                    None,
                    None,
                    None,
                    None,
                    None,
                    true,
                )
                .await,
            Err(LogMealError::Internal(_))
        ));

        // AC-3: Missing, foreign private, and soft-deleted food IDs return identical NotFound with zero writes.
        for bad_food_id in [Uuid::new_v4(), foreign_food_id, deleted_food_id] {
            let err = db
                .sync
                .log_mcp_meal(
                    user_a.id,
                    Uuid::new_v4(),
                    "2026-04-18",
                    "12:00",
                    &[
                        LogMealItemInput::New {
                            name: "Never Persisted".into(),
                            details: make_details(99.0, None, vec![]),
                            quantity: 50.0,
                            portion_id: None,
                        },
                        LogMealItemInput::Existing {
                            food_id: bad_food_id,
                            quantity: 50.0,
                            portion_id: None,
                            confirm_duplicate_of_log_id: None,
                        },
                    ],
                )
                .await
                .unwrap_err();
            match err {
                LogMealError::NotFound {
                    item_index,
                    message,
                } => {
                    assert_eq!(item_index, 1);
                    assert_eq!(message, "Food not found");
                }
                other => panic!("expected NotFound at item 1, got {other:?}"),
            }
        }

        let templates_after: i64 =
            sqlx::query_scalar("SELECT count(*) FROM meal_templates WHERE user_id = $1")
                .bind(user_a.id)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        let logs_after: i64 =
            sqlx::query_scalar("SELECT count(*) FROM meal_logs WHERE user_id = $1")
                .bind(user_a.id)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        let receipts_after: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM mcp_mutation_receipts WHERE user_id = $1 AND tool_name = 'log_meal'",
        )
        .bind(user_a.id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert_eq!(templates_after, templates_before);
        assert_eq!(logs_after, logs_before);
        assert_eq!(receipts_after, receipts_before);

        // AC-5: Intra-batch duplicate personal food rolls back completely without exposing any rolled-back ID.
        let intra_details = make_details(210.0, Some("Marca Intra"), vec![]);
        let intra_err = db
            .sync
            .log_mcp_meal(
                user_a.id,
                Uuid::new_v4(),
                "2026-04-18",
                "13:00",
                &[
                    LogMealItemInput::New {
                        name: "Yogurt Intra".into(),
                        details: intra_details.clone(),
                        quantity: 100.0,
                        portion_id: None,
                    },
                    LogMealItemInput::New {
                        name: "  yogurt intra  ".into(),
                        details: intra_details,
                        quantity: 50.0,
                        portion_id: None,
                    },
                ],
            )
            .await
            .unwrap_err();
        assert!(matches!(
            intra_err,
            LogMealError::IntraBatchDuplicatePersonalFood {
                item_index: 1,
                earlier_item_index: 0,
            }
        ));
        let templates_after_intra: i64 =
            sqlx::query_scalar("SELECT count(*) FROM meal_templates WHERE user_id = $1")
                .bind(user_a.id)
                .fetch_one(&db.sync.pool)
                .await
                .unwrap();
        assert_eq!(templates_after_intra, templates_before);

        // AC-5: Two-session concurrent exact duplicate create via advisory lock: 1 winner, loser rolls back with candidate.
        let race_details = make_details(180.0, Some("Marca Race"), vec![]);
        let (locked_tx, locked_rx) = oneshot::channel::<()>();
        let (release_tx, release_rx) = oneshot::channel::<()>();
        let sync_1 = db.sync.clone();
        let race_details_1 = race_details.clone();
        let winner_task = tokio::spawn(async move {
            sync_1
                .log_mcp_meal_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    "2026-04-18",
                    "14:00",
                    &[LogMealItemInput::New {
                        name: "Granola Race".into(),
                        details: race_details_1,
                        quantity: 45.0,
                        portion_id: None,
                    }],
                    None,
                    Some(Box::pin(async move {
                        let _ = locked_tx.send(());
                        let _ = tokio::time::timeout(Duration::from_secs(5), release_rx).await;
                    })),
                    None,
                    None,
                    None,
                    false,
                )
                .await
        });

        tokio::time::timeout(Duration::from_secs(5), locked_rx)
            .await
            .expect("winner should acquire name lock")
            .unwrap();

        let sync_2 = db.sync.clone();
        let race_details_2 = race_details.clone();
        let loser_task = tokio::spawn(async move {
            sync_2
                .log_mcp_meal(
                    user_a.id,
                    Uuid::new_v4(),
                    "2026-04-18",
                    "14:05",
                    &[
                        LogMealItemInput::New {
                            name: "Acompañamiento Perdido".into(),
                            details: make_details(50.0, None, vec![]),
                            quantity: 20.0,
                            portion_id: None,
                        },
                        LogMealItemInput::New {
                            name: "  granola race ".into(),
                            details: race_details_2,
                            quantity: 60.0,
                            portion_id: None,
                        },
                    ],
                )
                .await
        });

        tokio::time::sleep(Duration::from_millis(80)).await;
        let _ = release_tx.send(());

        let winner_outcome = tokio::time::timeout(Duration::from_secs(5), winner_task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let winner_food_id = winner_outcome.result.items[0].food_id;

        let loser_err = tokio::time::timeout(Duration::from_secs(5), loser_task)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err();
        match loser_err {
            LogMealError::DuplicatePersonalFood {
                item_index,
                duplicate,
            } => {
                assert_eq!(item_index, 1);
                assert_eq!(duplicate.candidates.len(), 1);
                assert_eq!(duplicate.candidates[0].food_id, winner_food_id);
                assert!(!duplicate.has_more_candidates);
            }
            other => panic!("expected DuplicatePersonalFood for loser, got {other:?}"),
        }
        // Verify loser's item 0 was completely rolled back.
        let loser_item0_exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM meal_templates WHERE user_id = $1 AND name = 'Acompañamiento Perdido')",
        )
        .bind(user_a.id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert!(!loser_item0_exists);

        // AC-5: Cross-user non-conflict + similar name without silent substitution + explicit candidate reuse via Existing.
        let user_b_same_name = db
            .sync
            .log_mcp_meal(
                user_b.id,
                Uuid::new_v4(),
                "2026-04-18",
                "14:10",
                &[LogMealItemInput::New {
                    name: "Granola Race".into(),
                    details: race_details.clone(),
                    quantity: 45.0,
                    portion_id: None,
                }],
            )
            .await
            .unwrap();
        assert!(user_b_same_name.committed_fresh);

        let similar_diff_brand = db
            .sync
            .log_mcp_meal(
                user_a.id,
                Uuid::new_v4(),
                "2026-04-18",
                "14:15",
                &[LogMealItemInput::New {
                    name: "Granola Race".into(),
                    details: make_details(180.0, Some("Otra Marca"), vec![]),
                    quantity: 45.0,
                    portion_id: None,
                }],
            )
            .await
            .unwrap();
        assert!(similar_diff_brand.committed_fresh);
        assert_ne!(similar_diff_brand.result.items[0].food_id, winner_food_id);

        let explicit_reuse = db
            .sync
            .log_mcp_meal(
                user_a.id,
                Uuid::new_v4(),
                "2026-04-18",
                "14:20",
                &[LogMealItemInput::Existing {
                    food_id: winner_food_id,
                    quantity: 60.0,
                    portion_id: None,
                    confirm_duplicate_of_log_id: None,
                }],
            )
            .await
            .unwrap();
        assert!(explicit_reuse.committed_fresh);
        assert!(!explicit_reuse.created_any_food);
        assert_eq!(explicit_reuse.result.items[0].food_id, winner_food_id);

        // AC-5: Existing-food delete racing FOR SHARE blocks until log_meal commits with consistent pre-delete template.
        let (share_locked_tx, share_locked_rx) = oneshot::channel::<()>();
        let (share_release_tx, share_release_rx) = oneshot::channel::<()>();
        let sync_log = db.sync.clone();
        let log_task = tokio::spawn(async move {
            sync_log
                .log_mcp_meal_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    "2026-04-18",
                    "15:00",
                    &[LogMealItemInput::Existing {
                        food_id: winner_food_id,
                        quantity: 30.0,
                        portion_id: None,
                        confirm_duplicate_of_log_id: None,
                    }],
                    None,
                    None,
                    None,
                    Some(Box::pin(async move {
                        let _ = share_locked_tx.send(());
                        let _ =
                            tokio::time::timeout(Duration::from_secs(5), share_release_rx).await;
                    })),
                    None,
                    false,
                )
                .await
        });

        tokio::time::timeout(Duration::from_secs(5), share_locked_rx)
            .await
            .expect("log_meal should hold FOR SHARE lock")
            .unwrap();

        let sync_del = db.sync.clone();
        let del_task = tokio::spawn(async move {
            sync_del
                .soft_delete_personal_food(user_a.id, winner_food_id)
                .await
        });

        tokio::time::sleep(Duration::from_millis(80)).await;
        assert!(
            !del_task.is_finished(),
            "soft_delete_personal_food must wait on FOR SHARE lock held by log_meal"
        );
        let _ = share_release_tx.send(());

        let log_res = tokio::time::timeout(Duration::from_secs(5), log_task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(log_res.committed_fresh);
        let (_, already_deleted) = tokio::time::timeout(Duration::from_secs(5), del_task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(!already_deleted);

        cleanup_identity_test_database(&db, &schema).await;
    }

    #[tokio::test]
    async fn mcp_recent_duplicate_meal_log_guard_and_concurrency_postgres() {
        use crate::connectors::user::NewUser;

        let Some((db, schema)) = isolated_identity_test_database().await else {
            return;
        };
        let user = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "mcp-recent-dup-user",
                &NewUser {
                    email: "mcp-recent-dup@example.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();

        let damasco_details = FoodDetails {
            schema_version: FOOD_SCHEMA_VERSION,
            canonical_unit: CanonicalUnit::G,
            nutrition_per100: NutritionValues {
                calories: 48.0,
                protein: 1.4,
                carbs: 11.1,
                fat: 0.4,
                fiber: Some(2.0),
                sodium_mg: Some(1.0),
                cholesterol_mg: Some(0.0),
                extended_nutrition: BTreeMap::new(),
            },
            portions: vec![PortionDefinition {
                id: "unit-small".into(),
                name: "Unidad chica".into(),
                portion_quantity: 1.0,
                canonical_quantity: 35.0,
            }],
            chilean_seals: vec![],
            brand: None,
            category: Some("Frutas".into()),
            typical_time: None,
        };

        // 1. First log_meal(kind=new) commits Damasco + meal_log.
        let op1 = Uuid::new_v4();
        let first = db
            .sync
            .log_mcp_meal(
                user.id,
                op1,
                "2026-12-15",
                "12:00",
                &[LogMealItemInput::New {
                    name: "Damasco".into(),
                    details: damasco_details.clone(),
                    quantity: 6.0,
                    portion_id: Some("unit-small".into()),
                }],
            )
            .await
            .unwrap();
        assert!(first.committed_fresh);
        let food_id = first.result.items[0].food_id;
        let first_log_id = first.result.items[0].log_id;

        // Exact operationId replay still returns idempotent success.
        let replay = db
            .sync
            .log_mcp_meal(
                user.id,
                op1,
                "2026-12-15",
                "12:00",
                &[LogMealItemInput::New {
                    name: "Damasco".into(),
                    details: damasco_details.clone(),
                    quantity: 6.0,
                    portion_id: Some("unit-small".into()),
                }],
            )
            .await
            .unwrap();
        assert!(!replay.committed_fresh);
        assert_eq!(replay.result.items[0].log_id, first_log_id);

        // 2. Retrying with kind=existing and a NEW operationId within 120s is rejected atomically
        //    (even when mixed with a New item, leaving zero partial writes).
        let op2 = Uuid::new_v4();
        let dup_err = db
            .sync
            .log_mcp_meal(
                user.id,
                op2,
                "2026-12-15",
                "12:00",
                &[
                    LogMealItemInput::New {
                        name: "Should Rollback".into(),
                        details: damasco_details.clone(),
                        quantity: 100.0,
                        portion_id: None,
                    },
                    LogMealItemInput::Existing {
                        food_id,
                        quantity: 6.0,
                        portion_id: Some("unit-small".into()),
                        confirm_duplicate_of_log_id: None,
                    },
                ],
            )
            .await
            .unwrap_err();
        match dup_err {
            LogMealError::RecentDuplicateMealLog {
                item_index,
                duplicate,
            } => {
                assert_eq!(item_index, 1);
                assert_eq!(duplicate.existing_log_id, first_log_id);
                assert_eq!(duplicate.food_id, food_id);
                assert!((duplicate.canonical_quantity - 210.0).abs() <= 1e-6);
            }
            other => panic!("expected RecentDuplicateMealLog, got {other:?}"),
        }
        let rolled_back_foods: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM meal_templates WHERE user_id = $1 AND name = 'Should Rollback'",
        )
        .bind(user.id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert_eq!(rolled_back_foods, 0);

        // 3. Different quantity or different time succeeds.
        let diff_qty = db
            .sync
            .log_mcp_meal(
                user.id,
                Uuid::new_v4(),
                "2026-12-15",
                "12:00",
                &[LogMealItemInput::Existing {
                    food_id,
                    quantity: 3.0,
                    portion_id: Some("unit-small".into()),
                    confirm_duplicate_of_log_id: None,
                }],
            )
            .await
            .unwrap();
        assert!(diff_qty.committed_fresh);

        // 4. Intra-batch duplicate existing items in the SAME log_meal are NOT self-blocked.
        let intra = db
            .sync
            .log_mcp_meal(
                user.id,
                Uuid::new_v4(),
                "2026-12-15",
                "13:00",
                &[
                    LogMealItemInput::Existing {
                        food_id,
                        quantity: 2.0,
                        portion_id: Some("unit-small".into()),
                        confirm_duplicate_of_log_id: None,
                    },
                    LogMealItemInput::Existing {
                        food_id,
                        quantity: 2.0,
                        portion_id: Some("unit-small".into()),
                        confirm_duplicate_of_log_id: None,
                    },
                ],
            )
            .await
            .unwrap();
        assert!(intra.committed_fresh);
        assert_eq!(intra.result.items.len(), 2);

        // 5. Concurrent log_meal(kind=existing) with distinct operationIds: 1 commits, 1 conflicts.
        let concurrent_items_a = [LogMealItemInput::Existing {
            food_id,
            quantity: 4.0,
            portion_id: Some("unit-small".into()),
            confirm_duplicate_of_log_id: None,
        }];
        let concurrent_items_b = [LogMealItemInput::Existing {
            food_id,
            quantity: 4.0,
            portion_id: Some("unit-small".into()),
            confirm_duplicate_of_log_id: None,
        }];
        let (c1, c2) = tokio::join!(
            db.sync.log_mcp_meal(
                user.id,
                Uuid::new_v4(),
                "2026-12-15",
                "15:00",
                &concurrent_items_a,
            ),
            db.sync.log_mcp_meal(
                user.id,
                Uuid::new_v4(),
                "2026-12-15",
                "15:00",
                &concurrent_items_b,
            ),
        );
        match (c1, c2) {
            (Ok(ok), Err(LogMealError::RecentDuplicateMealLog { duplicate, .. }))
            | (Err(LogMealError::RecentDuplicateMealLog { duplicate, .. }), Ok(ok)) => {
                assert!(ok.committed_fresh);
                assert_eq!(duplicate.existing_log_id, ok.result.items[0].log_id);
            }
            other => panic!("expected one commit and one RecentDuplicateMealLog, got {other:?}"),
        }

        // 6. Concurrent log_food with distinct operationIds: 1 Logged, 1 RecentDuplicate.
        let explicit_16 = LogFoodTimeIntent::Explicit {
            date: "2026-12-15".into(),
            time: "16:00".into(),
        };
        let (f1, f2) = tokio::join!(
            db.sync.create_mcp_consumption(
                user.id,
                Uuid::new_v4(),
                food_id,
                100.0,
                None,
                &explicit_16,
                None,
            ),
            db.sync.create_mcp_consumption(
                user.id,
                Uuid::new_v4(),
                food_id,
                100.0,
                None,
                &explicit_16,
                None,
            ),
        );
        let log_food_winner_id = match (f1.unwrap(), f2.unwrap()) {
            (
                CreateMcpConsumptionOutcome::Logged(log),
                CreateMcpConsumptionOutcome::RecentDuplicate(dup),
            )
            | (
                CreateMcpConsumptionOutcome::RecentDuplicate(dup),
                CreateMcpConsumptionOutcome::Logged(log),
            ) => {
                assert_eq!(dup.existing_log_id, log.id);
                log.id
            }
            other => panic!("expected one Logged and one RecentDuplicate, got {other:?}"),
        };

        // 7. Soft-deleted prior log is allowed to be logged again.
        sqlx::query("UPDATE meal_logs SET deleted_at = updated_at + 1 WHERE id = $1")
            .bind(log_food_winner_id)
            .execute(&db.sync.pool)
            .await
            .unwrap();
        let after_delete = db
            .sync
            .create_mcp_consumption(
                user.id,
                Uuid::new_v4(),
                food_id,
                100.0,
                None,
                &explicit_16,
                None,
            )
            .await
            .unwrap();
        let second_log_id = match after_delete {
            CreateMcpConsumptionOutcome::Logged(log) => log.id,
            other => panic!("expected Logged after soft delete, got {other:?}"),
        };

        // 8. Prior log whose MCP receipt created_at is older than 120s is allowed to be logged again,
        //    even when meal_logs.updated_at is refreshed to now (editing old record must not reopen window).
        sqlx::query(
            "UPDATE mcp_mutation_receipts SET created_at = created_at - $2 \
             WHERE user_id = $1 AND tool_name = 'log_food' AND operation_id = $3",
        )
        .bind(user.id)
        .bind(RECENT_DUPLICATE_MEAL_LOG_WINDOW_MS + 5_000)
        .bind(second_log_id)
        .execute(&db.sync.pool)
        .await
        .unwrap();
        sqlx::query(
            "UPDATE meal_logs SET updated_at = floor(extract(epoch from clock_timestamp()) * 1000)::bigint WHERE id = $1",
        )
        .bind(second_log_id)
        .execute(&db.sync.pool)
        .await
        .unwrap();
        let after_window = db
            .sync
            .create_mcp_consumption(
                user.id,
                Uuid::new_v4(),
                food_id,
                100.0,
                None,
                &explicit_16,
                None,
            )
            .await
            .unwrap();
        assert!(matches!(
            after_window,
            CreateMcpConsumptionOutcome::Logged(_)
        ));

        cleanup_identity_test_database(&db, &schema).await;
    }

    #[test]
    fn mcp_receipt_v1_confirm_duplicate_backwards_compat() {
        let food_id = Uuid::new_v4();
        let confirmed_id = Uuid::new_v4();

        // Legacy V1 log_food receipt without confirmDuplicateOfLogId deserializes cleanly.
        let legacy_log_food = serde_json::json!({
            "foodId": food_id,
            "enteredQuantity": 100.0,
            "timeIntent": { "mode": "omitted" }
        });
        let decoded_food: LogFoodIntentV1 = serde_json::from_value(legacy_log_food).unwrap();
        assert_eq!(decoded_food.confirm_duplicate_of_log_id, None);
        let reencoded_food = serde_json::to_value(&decoded_food).unwrap();
        assert!(reencoded_food.get("confirmDuplicateOfLogId").is_none());

        // Confirmed V1 log_food receipt round-trips confirmDuplicateOfLogId in camelCase.
        let confirmed_food = LogFoodIntentV1 {
            food_id,
            entered_quantity: 100.0,
            portion_id: None,
            time_intent: LogFoodTimeIntent::Omitted,
            confirm_duplicate_of_log_id: Some(confirmed_id),
        };
        let encoded_confirmed = serde_json::to_value(&confirmed_food).unwrap();
        assert_eq!(
            encoded_confirmed["confirmDuplicateOfLogId"],
            serde_json::json!(confirmed_id)
        );
        assert_eq!(
            serde_json::from_value::<LogFoodIntentV1>(encoded_confirmed).unwrap(),
            confirmed_food
        );

        // Legacy V1 log_meal receipt without confirmDuplicateOfLogId deserializes cleanly.
        let legacy_log_meal = serde_json::json!({
            "date": "2026-12-15",
            "time": "12:00",
            "items": [{
                "kind": "existing",
                "food_id": food_id,
                "quantity": 100.0
            }]
        });
        let decoded_meal: LogMealIntentV1 = serde_json::from_value(legacy_log_meal).unwrap();
        assert_eq!(
            decoded_meal.items,
            vec![LogMealIntentItemV1::Existing {
                food_id,
                quantity: 100.0,
                portion_id: None,
                confirm_duplicate_of_log_id: None,
            }]
        );
        let reencoded_meal = serde_json::to_value(&decoded_meal).unwrap();
        assert!(
            reencoded_meal["items"][0]
                .get("confirmDuplicateOfLogId")
                .is_none()
        );

        // Confirmed V1 log_meal receipt serializes confirmDuplicateOfLogId in camelCase for SQL matching.
        let confirmed_meal = LogMealIntentV1 {
            date: "2026-12-15".into(),
            time: "12:00".into(),
            items: vec![LogMealIntentItemV1::Existing {
                food_id,
                quantity: 100.0,
                portion_id: None,
                confirm_duplicate_of_log_id: Some(confirmed_id),
            }],
        };
        let encoded_meal = serde_json::to_value(&confirmed_meal).unwrap();
        assert_eq!(
            encoded_meal["items"][0]["confirmDuplicateOfLogId"],
            serde_json::json!(confirmed_id)
        );
        assert_eq!(
            serde_json::from_value::<LogMealIntentV1>(encoded_meal).unwrap(),
            confirmed_meal
        );
    }

    #[tokio::test]
    async fn mcp_bal120_cross_minute_window_and_confirmed_repeats_postgres() {
        use crate::connectors::user::NewUser;
        use std::time::Duration;
        use tokio::sync::oneshot;

        let Some((db, schema)) = isolated_identity_test_database().await else {
            return;
        };
        let user_a = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "bal120-user-a",
                &NewUser {
                    email: "bal120-a@example.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();
        let user_b = db
            .user
            .provision_identity(
                "https://issuer.example.invalid",
                "bal120-user-b",
                &NewUser {
                    email: "bal120-b@example.invalid".into(),
                    name: None,
                    given_name: None,
                    family_name: None,
                    picture: None,
                },
            )
            .await
            .unwrap();

        let food_details = FoodDetails {
            schema_version: FOOD_SCHEMA_VERSION,
            canonical_unit: CanonicalUnit::G,
            nutrition_per100: NutritionValues {
                calories: 165.0,
                protein: 31.0,
                carbs: 0.0,
                fat: 3.6,
                fiber: None,
                sodium_mg: None,
                cholesterol_mg: None,
                extended_nutrition: BTreeMap::new(),
            },
            portions: vec![],
            chilean_seals: vec![],
            brand: None,
            category: Some("Proteínas".into()),
            typical_time: None,
        };

        let food_a_id = Uuid::new_v4();
        let other_food_a_id = Uuid::new_v4();
        let food_b_id = Uuid::new_v4();
        for (uid, fid, name) in [
            (user_a.id, food_a_id, "Pollo BAL120"),
            (user_a.id, other_food_a_id, "Arroz BAL120"),
            (user_b.id, food_b_id, "Pollo BAL120 B"),
        ] {
            assert!(matches!(
                db.sync
                    .create_mcp_food(uid, fid, name, &food_details)
                    .await
                    .unwrap(),
                CreatePersonalFoodOutcome::Created(_)
            ));
        }

        // AC-1: Automatic-time retry across minute boundary (13:59 -> 14:00, 4s apart) is detected.
        let t0: i64 = 1_797_353_998_000;
        let op_min_1 = Uuid::new_v4();
        let CreateMcpConsumptionOutcome::Logged(min_log_1) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                op_min_1,
                food_a_id,
                150.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-15".into(), "13:59".into())))),
                Some(t0),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged for initial automatic-time entry");
        };

        let CreateMcpConsumptionOutcome::RecentDuplicate(min_dup) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                150.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-15".into(), "14:00".into())))),
                Some(t0 + 4_000),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected RecentDuplicate across minute boundary");
        };
        assert_eq!(min_dup.existing_log_id, min_log_1.id);
        assert_eq!(min_dup.created_at, t0);

        // AC-1: Exact 120s boundary: delta == 120_000 ms is blocked; delta == 120_001 ms is allowed.
        let CreateMcpConsumptionOutcome::RecentDuplicate(at_boundary) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                150.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-15".into(), "14:01".into())))),
                Some(t0 + RECENT_DUPLICATE_MEAL_LOG_WINDOW_MS),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected RecentDuplicate at exact 120_000 ms boundary");
        };
        assert_eq!(at_boundary.existing_log_id, min_log_1.id);

        let CreateMcpConsumptionOutcome::Logged(after_boundary) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                150.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-15".into(), "14:01".into())))),
                Some(t0 + RECENT_DUPLICATE_MEAL_LOG_WINDOW_MS + 1),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged at 120_001 ms");
        };
        assert_ne!(after_boundary.id, min_log_1.id);

        // AC-1: Automatic-time retry across midnight boundary (2026-12-15 23:59 -> 2026-12-16 00:00).
        let t_midnight: i64 = t0 + 10_000_000;
        let CreateMcpConsumptionOutcome::Logged(midnight_log) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                175.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-15".into(), "23:59".into())))),
                Some(t_midnight),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged before midnight");
        };
        let CreateMcpConsumptionOutcome::RecentDuplicate(midnight_dup) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                175.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-16".into(), "00:00".into())))),
                Some(t_midnight + 4_000),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected RecentDuplicate across midnight boundary");
        };
        assert_eq!(midnight_dup.existing_log_id, midnight_log.id);

        // AC-1: Distinct explicit schedules within 120s (13:59 vs 14:00) AND explicit 08:00 vs automatic 14:00 succeed.
        let t_explicit: i64 = t_midnight + 1_000_000;
        let exp_1359 = LogFoodTimeIntent::Explicit {
            date: "2026-12-15".into(),
            time: "13:59".into(),
        };
        let exp_1400 = LogFoodTimeIntent::Explicit {
            date: "2026-12-15".into(),
            time: "14:00".into(),
        };
        let exp_0800 = LogFoodTimeIntent::Explicit {
            date: "2026-12-15".into(),
            time: "08:00".into(),
        };
        assert!(matches!(
            db.sync
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    120.0,
                    None,
                    &exp_1359,
                    None,
                    None,
                    Some(t_explicit),
                    None,
                    false,
                )
                .await
                .unwrap(),
            CreateMcpConsumptionOutcome::Logged(_)
        ));
        assert!(matches!(
            db.sync
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    120.0,
                    None,
                    &exp_1400,
                    None,
                    None,
                    Some(t_explicit + 4_000),
                    None,
                    false,
                )
                .await
                .unwrap(),
            CreateMcpConsumptionOutcome::Logged(_)
        ));
        assert!(matches!(
            db.sync
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    90.0,
                    None,
                    &exp_0800,
                    None,
                    None,
                    Some(t_explicit + 5_000),
                    None,
                    false,
                )
                .await
                .unwrap(),
            CreateMcpConsumptionOutcome::Logged(_)
        ));
        assert!(matches!(
            db.sync
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    90.0,
                    None,
                    &LogFoodTimeIntent::Omitted,
                    None,
                    Some(Box::new(|| Ok(("2026-12-15".into(), "14:00".into())))),
                    Some(t_explicit + 6_000),
                    None,
                    false,
                )
                .await
                .unwrap(),
            CreateMcpConsumptionOutcome::Logged(_)
        ));

        // AC-1: Concurrent automatic-time log_food calls across minute boundary serialize via mcp_food_log lock.
        let t_race: i64 = t_explicit + 1_000_000;
        let (locked_tx, locked_rx) = oneshot::channel::<()>();
        let (release_tx, release_rx) = oneshot::channel::<()>();
        let sync_a = db.sync.clone();
        let race_a = tokio::spawn(async move {
            sync_a
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    225.0,
                    None,
                    &LogFoodTimeIntent::Omitted,
                    None,
                    Some(Box::new(|| Ok(("2026-12-15".into(), "13:59".into())))),
                    Some(t_race),
                    Some(Box::pin(async move {
                        let _ = locked_tx.send(());
                        let _ = tokio::time::timeout(Duration::from_secs(5), release_rx).await;
                    })),
                    false,
                )
                .await
        });
        tokio::time::timeout(Duration::from_secs(5), locked_rx)
            .await
            .expect("task A should acquire mcp_food_log lock")
            .unwrap();

        let sync_b = db.sync.clone();
        let race_b = tokio::spawn(async move {
            sync_b
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    225.0,
                    None,
                    &LogFoodTimeIntent::Omitted,
                    None,
                    Some(Box::new(|| Ok(("2026-12-15".into(), "14:00".into())))),
                    Some(t_race + 4_000),
                    None,
                    false,
                )
                .await
        });

        let mut saw_waiting_lock = false;
        for _ in 0..100 {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
            )
            .fetch_one(&db.sync.pool)
            .await
            .unwrap();
            if waiting >= 1 {
                saw_waiting_lock = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            saw_waiting_lock,
            "expected second connection to block on mcp_food_log advisory lock"
        );

        let _ = release_tx.send(());
        let outcome_a = race_a.await.unwrap().unwrap();
        let outcome_b = race_b.await.unwrap().unwrap();
        let CreateMcpConsumptionOutcome::Logged(race_winner) = outcome_a else {
            panic!("expected task A to win, got {outcome_a:?}");
        };
        let CreateMcpConsumptionOutcome::RecentDuplicate(race_loser) = outcome_b else {
            panic!("expected task B to return RecentDuplicate, got {outcome_b:?}");
        };
        assert_eq!(race_loser.existing_log_id, race_winner.id);

        // AC-2: Editing an aged (>120s) MCP log via update_consumption (bumping updated_at) never reopens window.
        let t_edit_check = t_race + RECENT_DUPLICATE_MEAL_LOG_WINDOW_MS + 50_000;
        let updated = db
            .sync
            .update_consumption(user_a.id, race_winner.id, Some(225.0), None)
            .await
            .unwrap();
        assert!(updated.updated_at > race_winner.updated_at || updated.updated_at > 0);
        assert!(matches!(
            db.sync
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    225.0,
                    None,
                    &LogFoodTimeIntent::Omitted,
                    None,
                    Some(Box::new(|| Ok(("2026-12-15".into(), "14:05".into())))),
                    Some(t_edit_check),
                    None,
                    false,
                )
                .await
                .unwrap(),
            CreateMcpConsumptionOutcome::Logged(_)
        ));

        // AC-2: A meal_logs row without an MCP receipt (mobile/dashboard/import) does NOT trigger RecentDuplicate.
        let t_non_receipt = t_edit_check + 1_000_000;
        let exp_1800 = LogFoodTimeIntent::Explicit {
            date: "2026-12-15".into(),
            time: "18:00".into(),
        };
        let consumed_at_1800 = db
            .sync
            .local_datetime_to_epoch("2026-12-15", "18:00")
            .await
            .unwrap();
        let non_receipt_id = Uuid::new_v4();
        let snapshot_json = serde_json::to_value(food_details.snapshot()).unwrap();
        let entry_json = serde_json::to_value(MealLogEntry {
            entered_quantity: 110.0,
            portion_snapshot: None,
        })
        .unwrap();
        sqlx::query(
            r#"
            INSERT INTO meal_logs
                (id, user_id, template_id, name_snapshot, nutrition_snapshot,
                 canonical_quantity, entry_snapshot, consumed_at, updated_at, deleted_at)
            VALUES ($1, $2, $3, 'Pollo BAL120', $4, 110.0, $5, $6, $7, NULL)
            "#,
        )
        .bind(non_receipt_id)
        .bind(user_a.id)
        .bind(food_a_id)
        .bind(snapshot_json)
        .bind(entry_json)
        .bind(consumed_at_1800)
        .bind(t_non_receipt)
        .execute(&db.sync.pool)
        .await
        .unwrap();
        assert!(matches!(
            db.sync
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    110.0,
                    None,
                    &exp_1800,
                    None,
                    None,
                    Some(t_non_receipt + 1_000),
                    None,
                    false,
                )
                .await
                .unwrap(),
            CreateMcpConsumptionOutcome::Logged(_)
        ));

        // AC-3: Confirmed repeat in log_food (same-ms retry protection + intentional 3rd portion + concurrency + invalid confirmation).
        let t_confirm = t_non_receipt + 1_000_000;
        let CreateMcpConsumptionOutcome::Logged(log_1) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-15".into(), "19:00".into())))),
                Some(t_confirm),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged for log_1");
        };

        // Confirmed repeat at the exact same millisecond succeeds and creates log_2.
        let confirm_op_2 = Uuid::new_v4();
        let CreateMcpConsumptionOutcome::Logged(log_2) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                confirm_op_2,
                food_a_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                Some(log_1.id),
                Some(Box::new(|| Ok(("2026-12-15".into(), "19:00".into())))),
                Some(t_confirm),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged for confirmed repeat log_2");
        };
        assert_ne!(log_2.id, log_1.id);

        // Exact operationId replay of confirmed repeat returns AlreadyLogged(log_2).
        let CreateMcpConsumptionOutcome::AlreadyLogged(replay_2) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                confirm_op_2,
                food_a_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                Some(log_1.id),
                None,
                Some(t_confirm + 1_000),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected AlreadyLogged on replay of confirmed repeat");
        };
        assert_eq!(replay_2.id, log_2.id);

        // Retrying confirmation with a NEW operationId and stale confirmDuplicateOfLogId=log_1
        // (even in the same millisecond) returns RecentDuplicate pointing to log_2 (no 3rd entry).
        let CreateMcpConsumptionOutcome::RecentDuplicate(stale_retry) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                Some(log_1.id),
                Some(Box::new(|| Ok(("2026-12-15".into(), "19:01".into())))),
                Some(t_confirm),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected RecentDuplicate on stale confirmation retry");
        };
        assert_eq!(stale_retry.existing_log_id, log_2.id);

        // Intentional 3rd portion confirming log_2 succeeds cleanly.
        let CreateMcpConsumptionOutcome::Logged(log_3) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                Some(log_2.id),
                Some(Box::new(|| Ok(("2026-12-15".into(), "19:01".into())))),
                Some(t_confirm + 1_000),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged for intentional 3rd portion confirming log_2");
        };

        // Concurrent confirmed repeats for log_3 produce only 1 new entry.
        let (c_a, c_b) = tokio::join!(
            db.sync.create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                Some(log_3.id),
                Some(Box::new(|| Ok(("2026-12-15".into(), "19:01".into())))),
                Some(t_confirm + 2_000),
                None,
                false,
            ),
            db.sync.create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                food_a_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                Some(log_3.id),
                Some(Box::new(|| Ok(("2026-12-15".into(), "19:02".into())))),
                Some(t_confirm + 2_000),
                None,
                false,
            ),
        );
        match (c_a.unwrap(), c_b.unwrap()) {
            (
                CreateMcpConsumptionOutcome::Logged(winner),
                CreateMcpConsumptionOutcome::RecentDuplicate(dup),
            )
            | (
                CreateMcpConsumptionOutcome::RecentDuplicate(dup),
                CreateMcpConsumptionOutcome::Logged(winner),
            ) => {
                assert_eq!(dup.existing_log_id, winner.id);
            }
            other => {
                panic!(
                    "expected 1 Logged and 1 RecentDuplicate on concurrent confirm, got {other:?}"
                )
            }
        }

        // Invalid confirmDuplicateOfLogId cases (missing, cross-user, deleted, wrong food, wrong quantity).
        let CreateMcpConsumptionOutcome::Logged(user_b_log) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_b.id,
                Uuid::new_v4(),
                food_b_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-15".into(), "19:00".into())))),
                Some(t_confirm),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged for user_b");
        };
        let CreateMcpConsumptionOutcome::Logged(deleted_log) = db
            .sync
            .create_mcp_consumption_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                other_food_a_id,
                333.0,
                None,
                &LogFoodTimeIntent::Omitted,
                None,
                Some(Box::new(|| Ok(("2026-12-15".into(), "19:00".into())))),
                Some(t_confirm),
                None,
                false,
            )
            .await
            .unwrap()
        else {
            panic!("expected Logged for other_food_a_id");
        };
        // Different food ID -> Conflict
        assert!(matches!(
            db.sync
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    333.0,
                    None,
                    &LogFoodTimeIntent::Omitted,
                    Some(deleted_log.id),
                    Some(Box::new(|| Ok(("2026-12-15".into(), "19:01".into())))),
                    Some(t_confirm + 3_000),
                    None,
                    false,
                )
                .await,
            Err(AppError::Conflict(_))
        ));
        // Soft-delete deleted_log -> Conflict even for matching food
        db.sync
            .soft_delete_consumption(user_a.id, deleted_log.id)
            .await
            .unwrap();
        for bad_confirm_id in [Uuid::new_v4(), user_b_log.id, deleted_log.id] {
            let target_food = if bad_confirm_id == deleted_log.id {
                other_food_a_id
            } else {
                food_a_id
            };
            assert!(matches!(
                db.sync
                    .create_mcp_consumption_with_hooks(
                        user_a.id,
                        Uuid::new_v4(),
                        target_food,
                        333.0,
                        None,
                        &LogFoodTimeIntent::Omitted,
                        Some(bad_confirm_id),
                        Some(Box::new(|| Ok(("2026-12-15".into(), "19:01".into())))),
                        Some(t_confirm + 3_000),
                        None,
                        false,
                    )
                    .await,
                Err(AppError::Conflict(_))
            ));
        }
        // Different quantity -> Conflict
        assert!(matches!(
            db.sync
                .create_mcp_consumption_with_hooks(
                    user_a.id,
                    Uuid::new_v4(),
                    food_a_id,
                    999.0,
                    None,
                    &LogFoodTimeIntent::Omitted,
                    Some(log_1.id),
                    Some(Box::new(|| Ok(("2026-12-15".into(), "19:01".into())))),
                    Some(t_confirm + 3_000),
                    None,
                    false,
                )
                .await,
            Err(AppError::Conflict(_))
        ));

        // AC-3: log_meal confirmed repeat, same-ms retry protection, atomicity, and invalid confirmation.
        let t_meal = t_confirm + 1_000_000;
        let meal_1 = db
            .sync
            .log_mcp_meal_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                "2026-12-15",
                "20:00",
                &[
                    LogMealItemInput::Existing {
                        food_id: food_a_id,
                        quantity: 200.0,
                        portion_id: None,
                        confirm_duplicate_of_log_id: None,
                    },
                    LogMealItemInput::Existing {
                        food_id: other_food_a_id,
                        quantity: 100.0,
                        portion_id: None,
                        confirm_duplicate_of_log_id: None,
                    },
                ],
                None,
                None,
                None,
                None,
                Some(t_meal),
                false,
            )
            .await
            .unwrap();
        let meal_log_1a = meal_1.result.items[0].log_id;
        let meal_log_1b = meal_1.result.items[1].log_id;

        // Mixed confirmed + unconfirmed duplicate rolls back completely (including New food).
        let mixed_err = db
            .sync
            .log_mcp_meal_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                "2026-12-15",
                "20:00",
                &[
                    LogMealItemInput::New {
                        name: "BAL120 Atomic Rollback".into(),
                        details: food_details.clone(),
                        quantity: 50.0,
                        portion_id: None,
                    },
                    LogMealItemInput::Existing {
                        food_id: food_a_id,
                        quantity: 200.0,
                        portion_id: None,
                        confirm_duplicate_of_log_id: Some(meal_log_1a),
                    },
                    LogMealItemInput::Existing {
                        food_id: other_food_a_id,
                        quantity: 100.0,
                        portion_id: None,
                        confirm_duplicate_of_log_id: None,
                    },
                ],
                None,
                None,
                None,
                None,
                Some(t_meal),
                false,
            )
            .await
            .unwrap_err();
        match mixed_err {
            LogMealError::RecentDuplicateMealLog {
                item_index,
                duplicate,
            } => {
                assert_eq!(item_index, 2);
                assert_eq!(duplicate.existing_log_id, meal_log_1b);
            }
            other => panic!("expected RecentDuplicateMealLog at item 2, got {other:?}"),
        }
        let rolled_back: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM meal_templates WHERE user_id = $1 AND name = 'BAL120 Atomic Rollback'",
        )
        .bind(user_a.id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert_eq!(rolled_back, 0);

        // Confirmed log_meal succeeds at exact same millisecond.
        let meal_confirm_op = Uuid::new_v4();
        let meal_2 = db
            .sync
            .log_mcp_meal_with_hooks(
                user_a.id,
                meal_confirm_op,
                "2026-12-15",
                "20:00",
                &[LogMealItemInput::Existing {
                    food_id: food_a_id,
                    quantity: 200.0,
                    portion_id: None,
                    confirm_duplicate_of_log_id: Some(meal_log_1a),
                }],
                None,
                None,
                None,
                None,
                Some(t_meal),
                false,
            )
            .await
            .unwrap();
        assert!(meal_2.committed_fresh);
        let meal_log_2a = meal_2.result.items[0].log_id;

        // Replay of confirmed log_meal with same operationId succeeds idempotently.
        let meal_2_replay = db
            .sync
            .log_mcp_meal_with_hooks(
                user_a.id,
                meal_confirm_op,
                "2026-12-15",
                "20:00",
                &[LogMealItemInput::Existing {
                    food_id: food_a_id,
                    quantity: 200.0,
                    portion_id: None,
                    confirm_duplicate_of_log_id: Some(meal_log_1a),
                }],
                None,
                None,
                None,
                None,
                Some(t_meal + 1_000),
                false,
            )
            .await
            .unwrap();
        assert!(!meal_2_replay.committed_fresh);
        assert_eq!(meal_2_replay.result.items[0].log_id, meal_log_2a);

        // Retrying confirmed log_meal with NEW operationId and stale confirmDuplicateOfLogId=meal_log_1a
        // returns RecentDuplicateMealLog pointing to meal_log_2a (no 3rd entry).
        let meal_stale = db
            .sync
            .log_mcp_meal_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                "2026-12-15",
                "20:00",
                &[LogMealItemInput::Existing {
                    food_id: food_a_id,
                    quantity: 200.0,
                    portion_id: None,
                    confirm_duplicate_of_log_id: Some(meal_log_1a),
                }],
                None,
                None,
                None,
                None,
                Some(t_meal),
                false,
            )
            .await
            .unwrap_err();
        match meal_stale {
            LogMealError::RecentDuplicateMealLog {
                item_index,
                duplicate,
            } => {
                assert_eq!(item_index, 0);
                assert_eq!(duplicate.existing_log_id, meal_log_2a);
            }
            other => {
                panic!("expected RecentDuplicateMealLog pointing to meal_log_2a, got {other:?}")
            }
        }

        // Invalid confirmDuplicateOfLogId in log_meal returns Conflict with item_index and rolls back.
        let bad_meal_confirm = db
            .sync
            .log_mcp_meal_with_hooks(
                user_a.id,
                Uuid::new_v4(),
                "2026-12-15",
                "20:00",
                &[
                    LogMealItemInput::New {
                        name: "BAL120 Bad Confirm Rollback".into(),
                        details: food_details,
                        quantity: 50.0,
                        portion_id: None,
                    },
                    LogMealItemInput::Existing {
                        food_id: food_a_id,
                        quantity: 200.0,
                        portion_id: None,
                        confirm_duplicate_of_log_id: Some(user_b_log.id),
                    },
                ],
                None,
                None,
                None,
                None,
                Some(t_meal + 1_000),
                false,
            )
            .await
            .unwrap_err();
        assert!(matches!(
            bad_meal_confirm,
            LogMealError::Conflict {
                item_index: Some(1),
                ..
            }
        ));
        let bad_confirm_rolled_back: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM meal_templates WHERE user_id = $1 AND name = 'BAL120 Bad Confirm Rollback'",
        )
        .bind(user_a.id)
        .fetch_one(&db.sync.pool)
        .await
        .unwrap();
        assert_eq!(bad_confirm_rolled_back, 0);

        cleanup_identity_test_database(&db, &schema).await;
    }
}

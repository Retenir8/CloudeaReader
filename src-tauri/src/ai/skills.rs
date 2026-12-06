use super::{config::Tier, Citation, Prepared};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Skill {
    AcademicTranslation,
    ContextMeaning,
    SentenceStructure,
    FormulaExplanation,
    FigureReading,
    MethodAnalysis,
    ParagraphSummary,
    CriticalReading,
}

#[derive(Clone, Copy)]
pub struct Definition {
    pub title: &'static str,
    pub tier: Tier,
    instruction: &'static str,
    fields: &'static [Field],
}

#[derive(Clone, Copy)]
struct Field(&'static str, &'static str, Shape);

#[derive(Clone, Copy)]
enum Shape {
    Text,
    List,
    Rows(&'static [Field]),
    Spans,
}

use Shape::{List, Rows, Spans, Text};

const TERMS: &[Field] = &[
    Field("term", "术语", Text),
    Field("translation", "译法", Text),
];
const VARIABLES: &[Field] = &[
    Field("symbol", "符号", Text),
    Field("definition", "含义", Text),
    Field("evidence", "原文证据", List),
];
const COMPONENTS: &[Field] = &[
    Field("name", "组件", Text),
    Field("input", "输入", Text),
    Field("output", "输出", Text),
    Field("role", "作用", Text),
];

const SKILLS: [Skill; 8] = [
    Skill::AcademicTranslation,
    Skill::ContextMeaning,
    Skill::SentenceStructure,
    Skill::FormulaExplanation,
    Skill::FigureReading,
    Skill::MethodAnalysis,
    Skill::ParagraphSummary,
    Skill::CriticalReading,
];

impl Skill {
    pub fn definition(self) -> Definition {
        match self {
            Self::AcademicTranslation => Definition {
                title: "学术翻译", tier: Tier::Light,
                instruction: "翻译为简体中文，保持数字、单位、符号和结论。original 要逐字引用一段发送原文。",
                fields: &[Field("original", "原文", Text), Field("translation", "译文", Text), Field("terms", "术语", Rows(TERMS))],
            },
            Self::ContextMeaning => Definition {
                title: "语境释义", tier: Tier::Light,
                instruction: "解释术语在本段的含义，区分通用定义和作者特殊用法。没有提供缩写全称则写未知。",
                fields: &[Field("term", "术语", Text), Field("contextMeaning", "文中含义", Text), Field("definition", "定义", Text), Field("abbreviation", "缩写", Text)],
            },
            Self::SentenceStructure => Definition {
                title: "长难句拆解", tier: Tier::Deep,
                instruction: "original 逐字引用一句原文。spans 使用 Unicode 码点的半开区间 start/end，标出句法成分。mainClause 指明主干。",
                fields: &[Field("original", "原句", Text), Field("spans", "句法成分", Spans), Field("mainClause", "句子主干", Text), Field("translation", "译文", Text)],
            },
            Self::FormulaExplanation => Definition {
                title: "公式讲解", tier: Tier::Deep,
                instruction: "公式按发送原文逐字引用。变量说明其定义和证据编号。区分计算步骤与前提。没看到公式则写未知。",
                fields: &[Field("formula", "公式", Text), Field("variables", "变量", Rows(VARIABLES)), Field("steps", "推导与计算", List), Field("assumptions", "前提", List)],
            },
            Self::FigureReading => Definition {
                title: "图表解读", tier: Tier::Deep,
                instruction: "仅分析能从所提供的图像、图注或原文确认的信息。未提供图片时，禁止描述视觉观察到的形状、颜色、数值和趋势。区分轴、图例、趋势与限制。",
                fields: &[Field("axes", "坐标与单位", List), Field("legend", "图例", List), Field("trends", "可确认的趋势", List), Field("limits", "阅读限制", List)],
            },
            Self::MethodAnalysis => Definition {
                title: "方法分析", tier: Tier::Deep,
                instruction: "分清各组件、输入、输出、连接和作用。参数与实验仅记录原文确认项。区分训练和推理。",
                fields: &[Field("components", "组件与作用", Rows(COMPONENTS)), Field("input", "输入", Text), Field("output", "输出", Text), Field("flow", "数据流", List), Field("parameters", "参数", List), Field("experiment", "实验条件", List)],
            },
            Self::ParagraphSummary => Definition {
                title: "段落总结", tier: Tier::Light,
                instruction: "概括提供的段落，分清要点与作者主张，保留限定条件。",
                fields: &[Field("keyPoints", "段落要点", List), Field("claims", "作者主张", List)],
            },
            Self::CriticalReading => Definition {
                title: "批判性阅读", tier: Tier::Deep,
                instruction: "分别列出作者主张、假设、局限和你的推断。证据不足时保留问题并说明未知。",
                fields: &[Field("authorClaims", "作者主张", List), Field("assumptions", "研究假设", List), Field("limitations", "局限", List), Field("inferences", "模型评价", List)],
            },
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableSkill {
    id: Skill,
    title: &'static str,
    tier: Tier,
    image: bool,
}

pub fn available() -> Vec<AvailableSkill> {
    SKILLS
        .into_iter()
        .map(|id| {
            let definition = id.definition();
            AvailableSkill {
                id,
                title: definition.title,
                tier: definition.tier,
                image: id == Skill::FigureReading,
            }
        })
        .collect()
}

fn example(fields: &[Field]) -> Value {
    let mut object = Map::new();
    for Field(key, _, shape) in fields {
        let value = match shape {
            Text => Value::String("未知".into()),
            List => serde_json::json!([]),
            Rows(fields) => Value::Array(vec![example(fields)]),
            Spans => serde_json::json!([{"start":0,"end":1,"role":"subject"}]),
        };
        object.insert((*key).into(), value);
    }
    Value::Object(object)
}

pub fn instruction(skill: Skill, with_image: bool) -> String {
    let definition = skill.definition();
    let mut shape = example(definition.fields);
    shape["evidence"] = serde_json::json!(["S1"]);
    let mut prompt = format!(
        "学术技能：{}。{} 仅输出以下结构的 JSON 对象，未知的文字填“未知”，未知列表使用空数组。示例只说明结构。证据数组只能填本次提供的编号。\n{shape}",
        definition.title, definition.instruction
    );
    if skill == Skill::SentenceStructure {
        prompt.push_str("\nrole 只能是 subject、predicate、object、modifier、clause、other。每个区间在原句范围中且互不重叠。");
    }
    if skill == Skill::FigureReading {
        prompt.push_str(if with_image {
            "\n本次请求包含用户确认的图像。"
        } else {
            "\n本次没有发送图像。仅依据文字，缺失的视觉细节写未知。"
        });
    }
    prompt
}

pub fn figure_schema() -> Value {
    let fields = Skill::FigureReading.definition().fields;
    let properties = fields
        .iter()
        .map(|field| field.0)
        .chain(["evidence"])
        .map(|key| {
            (
                key.to_owned(),
                serde_json::json!({"type":"array","items":{"type":"string"}}),
            )
        })
        .collect::<Map<_, _>>();
    serde_json::json!({
        "type": "object",
        "properties": properties,
        "required": properties.keys().collect::<Vec<_>>(),
        "additionalProperties": false,
    })
}

#[derive(Deserialize, Serialize)]
pub struct Section {
    label: String,
    value: Value,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultView {
    pub skill: Skill,
    title: String,
    sections: Vec<Section>,
    visual_access: Option<VisualAccess>,
    syntax: Vec<Syntax>,
    structured: bool,
}

impl ResultView {
    pub fn is_structured(&self) -> bool {
        self.structured
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum VisualAccess {
    Image,
    CaptionOnly,
}

#[derive(Deserialize, Serialize)]
struct Syntax {
    start: usize,
    end: usize,
    role: String,
}

fn checked_text(value: &Value) -> Option<&str> {
    let text = value.as_str()?.trim();
    (text.chars().count() <= 3500
        && !text
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t'))
    .then_some(text)
}

fn sanitize(field: &Field, value: &Value, plan: &Prepared) -> Option<Value> {
    match field.2 {
        Text => Some(Value::String(checked_text(value)?.to_owned())),
        List => {
            let items = value.as_array()?;
            if items.len() > 18 {
                return None;
            }
            let mut collected = Vec::with_capacity(items.len());
            for value in items {
                let text = checked_text(value)?;
                if field.0 != "evidence" || plan.anchors.contains_key(text) {
                    collected.push(Value::String(text.into()));
                }
            }
            Some(Value::Array(collected))
        }
        Rows(columns) => {
            let rows = value.as_array()?;
            if rows.len() > 18 {
                return None;
            }
            let mut collected = Vec::new();
            for row in rows {
                let mut records = Map::new();
                for column in columns {
                    records.insert(column.1.into(), sanitize(column, row.get(column.0)?, plan)?);
                }
                collected.push(Value::Object(records));
            }
            Some(Value::Array(collected))
        }
        Spans => None,
    }
}

fn parse(value: &Value, skill: Skill, plan: &Prepared) -> Option<(Vec<Section>, Vec<Syntax>)> {
    let definition = skill.definition();
    let mut spans: Vec<Syntax> = Vec::new();
    let mut sections = Vec::new();
    for field in definition.fields {
        let item = value.get(field.0)?;
        if matches!(field.2, Spans) {
            spans = serde_json::from_value(item.clone()).ok()?;
            let limit = checked_text(value.get("original")?)?.chars().count();
            spans.sort_by_key(|span| span.start);
            if spans.len() > 24
                || spans.iter().any(|span| {
                    span.start >= span.end
                        || span.end > limit
                        || ![
                            "subject",
                            "predicate",
                            "object",
                            "modifier",
                            "clause",
                            "other",
                        ]
                        .contains(&span.role.as_str())
                })
                || spans.windows(2).any(|pair| pair[0].end > pair[1].start)
            {
                return None;
            }
        } else {
            let item = sanitize(field, item, plan)?;
            if matches!(field.0, "original" | "formula") {
                let original = checked_text(&item)?;
                if original != "未知"
                    && (original.is_empty()
                        || !plan
                            .anchors
                            .values()
                            .any(|anchor| anchor.quote.contains(original)))
                {
                    return None;
                }
            }
            sections.push(Section {
                label: field.1.into(),
                value: item,
            });
        }
    }
    Some((sections, spans))
}

pub fn results(skill: Skill, raw: &str, plan: &Prepared) -> (ResultView, Vec<Citation>, bool) {
    let text = raw.trim();
    let text = text
        .strip_prefix("```json")
        .and_then(|value| value.strip_suffix("```"))
        .unwrap_or(text);
    let content = serde_json::from_str::<Value>(text).ok();
    let valid = content.as_ref().and_then(|value| parse(value, skill, plan));
    let structured = valid.is_some();
    let (sections, syntax) = valid.unwrap_or_default();
    let mut citations = Vec::new();
    let mut missing = false;
    if structured {
        let provided = content
            .as_ref()
            .and_then(|value| value["evidence"].as_array());
        missing = provided.is_none_or(|values| values.is_empty());
        for value in provided.into_iter().flatten().take(20) {
            if let Some((label, anchor)) = value
                .as_str()
                .and_then(|name| plan.anchors.get_key_value(name))
            {
                if !citations
                    .iter()
                    .any(|citation: &Citation| &citation.label == label)
                {
                    citations.push(Citation {
                        label: label.clone(),
                        anchor: anchor.clone(),
                    });
                }
            } else {
                missing = true;
            }
        }
    }
    let visual_access = (skill == Skill::FigureReading).then_some(if plan.image.is_some() {
        VisualAccess::Image
    } else {
        VisualAccess::CaptionOnly
    });
    (
        ResultView {
            skill,
            title: skill.definition().title.into(),
            sections,
            syntax,
            visual_access,
            structured,
        },
        citations,
        missing,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ai::{
            config::{Configuration, Profile, Protocol},
            Action,
        },
        storage::ir::Anchor,
    };
    use std::collections::BTreeMap;

    fn plan() -> Prepared {
        let quote = "Training uses a separate cohort. y = W*x + b.";
        let anchor = Anchor {
            document_id: "test".into(),
            source_id: "test-source".into(),
            revision: "test-revision".into(),
            block_id: "test-block".into(),
            start_offset: 0,
            end_offset: quote.len() as u32,
            quote: quote.into(),
            page_index: 0,
            regions: Vec::new(),
        };
        Prepared {
            config: Configuration {
                profile: Profile {
                    protocol: Protocol::Ollama,
                    base_url: "http://127.0.0.1:11434/v1".into(),
                    model: "fixture".into(),
                    enabled_offline: true,
                    supports_images: false,
                },
                credential: None,
            },
            tier: Tier::Light,
            system: String::new(),
            prompt: quote.into(),
            question: String::new(),
            anchors: BTreeMap::from([("S1".into(), anchor)]),
            action: Action::Ask,
            skill: None,
            image: None,
        }
    }

    #[test]
    fn catalog_covers_all_eight_schemas_and_filters_unregistered_citations() {
        let plan = plan();
        assert_eq!(available().len(), 8);
        for skill in SKILLS {
            let mut value = example(skill.definition().fields);
            if skill == Skill::SentenceStructure {
                value["original"] = serde_json::json!("Training uses a separate cohort.");
                value["spans"] = serde_json::json!([{"start":0,"end":8,"role":"subject"}]);
            }
            value["evidence"] = serde_json::json!(["S1", "S999", "S1"]);
            let (answer, cited, missing) = results(skill, &value.to_string(), &plan);
            assert!(answer.is_structured(), "{}", skill.definition().title);
            assert_eq!(cited.len(), 1);
            assert_eq!(cited[0].label, "S1");
            assert!(missing);
        }
    }

    #[test]
    fn refuses_fabricated_quotes_and_out_of_range_syntax() {
        let plan = plan();
        let fabricated = r#"{"formula":"y = X*r", "variables":[], "steps":[], "assumptions":[], "evidence":["S1"]}"#;
        assert!(!results(Skill::FormulaExplanation, fabricated, &plan)
            .0
            .is_structured());
        let spans = r#"{"original":"Training uses a separate cohort.","mainClause":"Training uses cohort","translation":"训练使用一个队列","spans":[{"start":1,"end":1000,"role":"subject"}],"evidence":["S1"]}"#;
        assert!(!results(Skill::SentenceStructure, spans, &plan)
            .0
            .is_structured());
        let valid = r#"{"formula":"y = W*x + b", "variables":[{"symbol":"W","definition":"权重","evidence":["S1","S333"]}], "steps":[], "assumptions":[], "evidence":["S1"]}"#;
        let (answer, citations, _) = results(Skill::FormulaExplanation, valid, &plan);
        assert!(answer.is_structured());
        assert_eq!(citations.len(), 1);
        assert!(!serde_json::to_string(&answer).unwrap().contains("S333"));
    }
}

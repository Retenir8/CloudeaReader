use super::{fault, ir::Anchor, library::INVALID, Result, Store, DATABASE};
use crate::{
    ai::visual::Picture,
    parser::{references, Block, Rect},
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, collections::HashSet};
use uuid::Uuid;

pub const ORIGINAL_PROMPT: &str =
    "解析该论文解决的问题，挑战，创新点，结合模型架构图详细解析模型各个组件，数据流，数据集等";
pub const PROMPT_VERSION: u32 = 1;
const PER_SECTION: usize = 5;
const INDEX: super::Fault = fault("REPORT_INDEX_REQUIRED", "请等待文献索引完成");

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Section {
    Problem,
    Challenges,
    Contributions,
    Architecture,
    DataFlow,
    Datasets,
    Limitations,
}

const SECTIONS: [Section; 7] = [
    Section::Problem,
    Section::Challenges,
    Section::Contributions,
    Section::Architecture,
    Section::DataFlow,
    Section::Datasets,
    Section::Limitations,
];

impl Section {
    fn cues(self) -> &'static [&'static str] {
        match self {
            Self::Problem => &[
                "abstract",
                "introduction",
                "objective",
                "address",
                "motivation",
                "摘要",
                "引言",
                "研究问题",
            ],
            Self::Challenges => &[
                "challenge",
                "difficult",
                "bottleneck",
                "overhead",
                "挑战",
                "难点",
                "瓶颈",
            ],
            Self::Contributions => &[
                "propose",
                "contribution",
                "introduce",
                "novel",
                "improve",
                "提出",
                "创新",
                "贡献",
            ],
            Self::Architecture => &[
                "architecture",
                "framework",
                "component",
                "encoder",
                "decoder",
                "calibrator",
                "结构",
                "组件",
                "架构",
            ],
            Self::DataFlow => &[
                "training",
                "inference",
                "input",
                "output",
                "forward",
                "takes",
                "receive",
                "训练",
                "推理",
                "输入",
                "输出",
            ],
            Self::Datasets => &[
                "dataset",
                "corpus",
                "collection",
                "validation",
                "preprocess",
                "split",
                "samples",
                "accuracy",
                "数据集",
                "数据划分",
                "预处理",
                "准确率",
            ],
            Self::Limitations => &[
                "limitation",
                "limit",
                "generalize",
                "uncertain",
                "only one",
                "局限",
                "限制",
                "泛化",
            ],
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Problem => "研究问题",
            Self::Challenges => "关键挑战",
            Self::Contributions => "创新点",
            Self::Architecture => "架构与组件",
            Self::DataFlow => "数据流",
            Self::Datasets => "数据集与实验",
            Self::Limitations => "研究局限",
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionDraft {
    section: Section,
    title: String,
    evidence: Vec<Anchor>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Figure {
    label: String,
    anchor: Anchor,
    region: Option<Rect>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notes {
    pub summaries: BTreeMap<Section, String>,
    pub components: Vec<[String; 4]>,
    pub datasets: Vec<[String; 5]>,
    pub training: String,
    pub inference: String,
    pub figure: Option<usize>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    id: String,
    title: String,
    created_at: String,
    prompt: String,
    prompt_version: u32,
    revision: String,
    first_page: u32,
    last_page: u32,
    covered_pages: usize,
    figures: Vec<Figure>,
    sections: Vec<SectionDraft>,
    notes: Notes,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    id: String,
    created_at: String,
}

fn score(section: Section, text: &str, heading: &str, page: u32) -> usize {
    let cues = section.cues();
    let mut relevance = cues.iter().filter(|cue| text.contains(**cue)).count() * 2
        + cues.iter().filter(|cue| heading.contains(**cue)).count();
    if section == Section::Problem && page == 0 {
        relevance += 1;
    }
    relevance
}

impl Store {
    pub fn create_report_draft(
        &mut self,
        document: &str,
        first: u32,
        last: u32,
        picture: Option<Picture>,
    ) -> Result<Draft> {
        if !self.indexed(document)? {
            return Err(INDEX);
        }
        let paper = self.paper(document)?;
        if first == 0 || last < first || last > paper.pages.ok_or(INVALID)? {
            return Err(INVALID);
        }
        let source = self.pdf_source(document, first - 1)?;
        let id = Uuid::new_v4().to_string();
        let created: String = self.repository.0.query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            [],
            |row| row.get(0),
        )?;
        let mut draft = Draft {
            id,
            title: paper.title,
            created_at: created,
            prompt: ORIGINAL_PROMPT.into(),
            prompt_version: PROMPT_VERSION,
            revision: super::ir::REVISION.into(),
            first_page: first,
            last_page: last,
            covered_pages: 0,
            figures: Vec::new(),
            sections: SECTIONS
                .into_iter()
                .map(|section| SectionDraft {
                    section,
                    title: section.title().into(),
                    evidence: Vec::new(),
                })
                .collect(),
            notes: Notes::default(),
        };
        if let Some(picture) = picture {
            let picture_page = picture.page_index.checked_add(1).ok_or(INVALID)?;
            if !(first..=last).contains(&picture_page)
                || !picture.region.valid()
                || self.pdf_source(document, picture.page_index)? != source
            {
                return Err(INVALID);
            }
            let label = format!("手动选定 · 第 {picture_page} 页");
            let anchor = Anchor {
                document_id: document.into(),
                source_id: source.clone(),
                revision: "pdf-region-1".into(),
                block_id: String::new(),
                start_offset: 0,
                end_offset: label.chars().count() as u32,
                quote: label.clone(),
                page_index: picture.page_index,
                regions: vec![picture.region],
            };
            draft.figures.push(Figure {
                label,
                anchor,
                region: Some(picture.region),
            });
        }
        let mut heading = String::new();
        let mut covered = HashSet::new();
        let mut seen = HashSet::new();
        let mut top: [Vec<(usize, String, u32)>; 7] = std::array::from_fn(|_| Vec::new());
        {
            let mut query = self.repository.0.prepare(
                "SELECT payload FROM document_blocks WHERE document_id=?1 AND page_index BETWEEN ?2 AND ?3 ORDER BY page_index,ordinal",
            )?;
            let rows = query.query_map(params![document, first - 1, last - 1], |row| {
                row.get::<_, String>(0)
            })?;
            for row in rows {
                let block: Block = serde_json::from_str(&row?).map_err(|_| DATABASE)?;
                if block.confidence < 0.55 || block.text.trim().is_empty() {
                    continue;
                }
                covered.insert(block.page_index);
                let text = block.text.to_lowercase();
                if block.kind == "heading" {
                    heading.clone_from(&text);
                    continue;
                }
                let length = block.text.chars().take(640).count() as u32;
                if let Some(key) = references::caption(&block.text) {
                    if key.starts_with("figure:") && draft.figures.len() < 12 {
                        draft.figures.push(Figure {
                            label: block.text.chars().take(120).collect(),
                            anchor: self.anchor(document, &block.id, 0, length)?,
                            region: block.visual_region.filter(|region| region.valid()),
                        });
                    }
                }
                if length < 22 || !seen.insert(<[u8; 32]>::from(Sha256::digest(&text))) {
                    continue;
                }
                for (section, candidates) in SECTIONS.into_iter().zip(&mut top) {
                    let rank = score(section, &text, &heading, block.page_index);
                    if rank == 0
                        || candidates.last().is_some_and(|candidate| {
                            candidates.len() == PER_SECTION && candidate.0 >= rank
                        })
                    {
                        continue;
                    }
                    candidates.push((rank, block.id.clone(), length));
                    candidates.sort_by_key(|item| std::cmp::Reverse(item.0));
                    candidates.truncate(PER_SECTION);
                }
            }
        }
        for (section, sources) in draft.sections.iter_mut().zip(top) {
            for (_, block, length) in sources {
                section
                    .evidence
                    .push(self.anchor(document, &block, 0, length)?);
            }
        }
        draft.covered_pages = covered.len();
        if let Some(index) = draft.figures.iter().position(|item| item.region.is_some()) {
            draft.notes.figure = Some(index);
        }
        self.repository.0.execute(
            "INSERT INTO reading_report_drafts(id,document_id,source_id,created_at,payload) VALUES(?1,?2,?3,?4,?5)",
            params![draft.id,document,source,draft.created_at,serde_json::to_string(&draft).map_err(|_| DATABASE)?],
        )?;
        Ok(draft)
    }

    pub fn report_drafts(&self, document: &str) -> Result<Vec<History>> {
        let mut statement = self.repository.0.prepare(
            "SELECT id,created_at FROM reading_report_drafts WHERE document_id=?1 ORDER BY created_at DESC,id LIMIT 100",
        )?;
        let rows = statement.query_map([document], |row| {
            Ok(History {
                id: row.get(0)?,
                created_at: row.get(1)?,
            })
        })?;
        rows.map(|record| record.map_err(Into::into)).collect()
    }

    pub fn report_draft(&self, document: &str, id: &str) -> Result<Draft> {
        let payload: String = self.repository.0.query_row(
            "SELECT r.payload FROM reading_report_drafts r JOIN document_sources s ON s.id=r.source_id
             WHERE r.document_id=?1 AND r.id=?2 AND s.document_id=?1",
            params![document,id], |row| row.get(0),
        ).optional()?.ok_or(INVALID)?;
        serde_json::from_str(&payload).map_err(|_| DATABASE)
    }

    pub fn save_report_notes(&self, document: &str, id: &str, notes: Notes) -> Result<()> {
        let mut draft = self.report_draft(document, id)?;
        if notes
            .figure
            .is_some_and(|index| index >= draft.figures.len())
            || notes.components.len() > 24
            || notes.datasets.len() > 24
            || notes
                .summaries
                .values()
                .chain([&notes.training, &notes.inference])
                .any(|text| text.chars().count() > 5000)
            || notes
                .components
                .iter()
                .flatten()
                .chain(notes.datasets.iter().flatten())
                .any(|text| text.chars().count() > 500)
        {
            return Err(INVALID);
        }
        draft.notes = notes;
        self.repository.0.execute(
            "UPDATE reading_report_drafts SET payload=?3 WHERE document_id=?1 AND id=?2",
            params![
                document,
                id,
                serde_json::to_string(&draft).map_err(|_| DATABASE)?
            ],
        )?;
        Ok(())
    }

    pub fn delete_report_draft(&self, document: &str, id: &str) -> Result<bool> {
        Ok(self.repository.0.execute(
            "DELETE FROM reading_report_drafts WHERE document_id=?1 AND id=?2",
            params![document, id],
        )? > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        parser::Parsed,
        storage::{
            keys::{Credential, Key},
            library::Metadata,
        },
    };

    struct Vault(Key);
    impl Credential for Vault {
        fn read(&self) -> Result<Option<Key>> {
            Ok(Some(self.0.clone()))
        }
        fn save(&self, _: &Key) -> Result<()> {
            Ok(())
        }
    }
    #[test]
    fn original_prompt_is_exact_and_evidence_priorities_use_actual_text() {
        assert_eq!(ORIGINAL_PROMPT, "解析该论文解决的问题，挑战，创新点，结合模型架构图详细解析模型各个组件，数据流，数据集等");
        assert!(
            score(
                Section::Datasets,
                "the collection contains 125 documents",
                "datasets and evaluation",
                2
            ) > 0
        );
        assert_eq!(
            score(
                Section::Limitations,
                "the collection contains 125 documents",
                "datasets and evaluation",
                2
            ),
            0
        );
    }

    #[test]
    fn drafts_survive_encrypted_migration_and_reopen_with_scoped_evidence() {
        let temp = tempfile::tempdir().unwrap();
        let vault = Vault(Key::new([35; 32]));
        let open = || Store::with_credential(temp.path(), &vault).unwrap();
        let document = {
            let mut store = open();
            let paper = store
                .import(
                    Some(include_bytes!("../../../public/specimen.pdf")),
                    Metadata {
                        title: "Draft migration fixture".into(),
                        pages: Some(1),
                        ..Default::default()
                    },
                    None,
                )
                .unwrap();
            let text = "The evaluation collection contains 125 labeled documents.";
            let rect = Rect {
                x: 0.1,
                y: 0.2,
                w: 0.55,
                h: 0.05,
            };
            let block = Block {
                id: "dataset".into(),
                page_index: 0,
                text: text.into(),
                rect,
                kind: "paragraph".into(),
                level: 0,
                confidence: 0.9,
                html_paragraph: None,
                visual_region: None,
                offsets: (0..text.len() as u32).collect(),
                lines: vec![(0, rect)],
                sentences: Vec::new(),
            };
            store
                .save_ir(
                    &paper.id,
                    Parsed {
                        pages: 1,
                        blocks: vec![block],
                    },
                )
                .unwrap();
            store.repository.0.execute_batch(
                "DROP TABLE reading_report_drafts; DELETE FROM schema_migrations WHERE version=15; PRAGMA user_version=14;",
            ).unwrap();
            paper.id
        };
        let id = {
            let mut store = open();
            let report = store.create_report_draft(&document, 1, 1, None).unwrap();
            assert_eq!(report.covered_pages, 1);
            assert_eq!(
                report
                    .sections
                    .iter()
                    .find(|group| group.section == Section::Datasets)
                    .unwrap()
                    .evidence[0]
                    .block_id,
                "dataset"
            );
            let notes = Notes {
                datasets: vec![[
                    "North".into(),
                    "125".into(),
                    "".into(),
                    "".into(),
                    "".into(),
                ]],
                ..Notes::default()
            };
            store
                .save_report_notes(&document, &report.id, notes)
                .unwrap();
            report.id
        };
        let store = open();
        assert_eq!(
            store.report_draft(&document, &id).unwrap().notes.datasets[0][1],
            "125"
        );
        assert!(store.report_draft("other-document", &id).is_err());
        store
            .repository
            .0
            .execute("DELETE FROM documents WHERE id=?1", [&document])
            .unwrap();
        assert!(store.report_drafts(&document).unwrap().is_empty());
    }
}

use super::*;
use keys::Key;
use std::{
    cell::RefCell,
    fs::OpenOptions,
    io::{Seek, SeekFrom},
};
#[derive(Default)]
struct Memory(RefCell<Option<Key>>);
impl Credential for Memory {
    fn read(&self) -> Result<Option<Key>> {
        Ok(self.0.borrow().clone())
    }
    fn save(&self, k: &Key) -> Result<()> {
        self.0.replace(Some(k.clone()));
        Ok(())
    }
}
#[test]
fn anchors_require_same_source_and_unambiguous_quote_after_reparse() {
    use crate::parser::{Block, Parsed, Rect};
    let root = tempfile::tempdir().unwrap();
    let mut store = Store::with_credential(root.path(), &Memory::default()).unwrap();
    let document = store
        .import(
            Some(include_bytes!("../../../public/specimen.pdf")),
            library::Metadata {
                title: "anchor".into(),
                pages: Some(1),
                ..Default::default()
            },
            None,
        )
        .unwrap();
    let rect = Rect {
        x: 0.1,
        y: 0.2,
        w: 0.5,
        h: 0.05,
    };
    let block = Block {
        id: "a".into(),
        page_index: 0,
        text: "甲aaaa乙".into(),
        rect,
        kind: "paragraph".into(),
        level: 0,
        confidence: 0.9,
        html_paragraph: None,
        visual_region: None,
        offsets: (0..6).collect(),
        lines: vec![(0, rect)],
        sentences: vec![(0, 6)],
    };
    store
        .save_ir(
            &document.id,
            Parsed {
                pages: 1,
                blocks: vec![block],
            },
        )
        .unwrap();
    let selection = ir::Selection {
        page_index: 0,
        quote: "aaa".into(),
        block_id: None,
        start_offset: None,
        end_offset: None,
        regions: vec![rect],
    };
    let from_pdf = store.selection_anchor(&document.id, &selection).unwrap();
    assert!(from_pdf.block_id.is_empty());
    assert_eq!(from_pdf.regions.len(), 1);
    let mut anchor = store.anchor(&document.id, "a", 1, 4).unwrap();
    assert_eq!(store.resolve(&anchor).unwrap().quote, "aaa");
    anchor.revision = "prior".into();
    assert!(store.resolve(&anchor).is_err());
    let mut unique = store.anchor(&document.id, "a", 4, 6).unwrap();
    unique.block_id = "old".into();
    assert_eq!(store.resolve(&unique).unwrap().start_offset, 4);
    unique.source_id = "other".into();
    assert!(store.resolve(&unique).is_err());
}

#[test]
fn persistent_store_survives_reopen_and_rejects_missing_key() {
    use crate::policy::NetworkMode;
    let root = tempfile::tempdir().unwrap();
    let vault = Memory::default();
    let open = || Store::with_credential(root.path(), &vault);
    let mut store = open().unwrap();
    assert!(matches!(open(), Err(BUSY)));
    assert_eq!(
        store.repository.network_mode().unwrap(),
        NetworkMode::Offline
    );
    store
        .repository
        .set_network_mode(NetworkMode::OnDemand)
        .unwrap();
    let sample = include_bytes!("../../../public/specimen.pdf");
    let id = store.blobs.put(&sample[..], sample.len() as u64).unwrap();
    drop(store);
    let store = open().unwrap();
    assert_eq!(
        store.repository.network_mode().unwrap(),
        NetworkMode::OnDemand
    );
    assert_eq!(
        store.blobs.read_range(id, 0, sample.len()).unwrap(),
        sample.as_slice()
    );
    let file = fs::read(root.path().join(format!("documents/{id}.enc"))).unwrap();
    assert!(!file.windows(4).any(|w| w == b"%PDF"));
    assert_eq!(
        fs::read_to_string(root.path().join("logs/app.log")).unwrap(),
        "storage.open\nstorage.open\n"
    );
    let key = vault.0.take().unwrap();
    drop(store);
    assert!(matches!(
        open(),
        Err(Fault {
            code: "KEY_RECOVERY_REQUIRED",
            ..
        })
    ));
    let wrong = Key::new([8; 32]);
    vault.save(&wrong).unwrap();
    assert!(matches!(open(), Err(DATABASE)));
    let blobs = Blobs::new(root.path().join("documents"), &wrong);
    assert_eq!(blobs.read_range(id, 0, 1), Err(INTEGRITY));
    vault.save(&key).unwrap();
    open().unwrap();
}
#[test]
fn vault_failure_never_creates_database() {
    struct Unavailable;
    impl Credential for Unavailable {
        fn read(&self) -> Result<Option<Key>> {
            Err(IO)
        }
        fn save(&self, _: &Key) -> Result<()> {
            panic!()
        }
    }
    let root = tempfile::tempdir().unwrap();
    assert!(Store::with_credential(root.path(), &Unavailable).is_err());
    assert_eq!(root.path().join("database").read_dir().unwrap().count(), 0);
}
#[test]
fn chunk_ranges_and_interruption() {
    let dir = tempfile::tempdir().unwrap();
    let store = Blobs::new(dir.path().into(), &Key::new([6; 32]));
    let mut bytes = vec![42; blob::CHUNK + 20];
    bytes[blob::CHUNK] = 99;
    assert!(store.put(&bytes[..10], 1000).is_err());
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    let id = store.put(&bytes[..], bytes.len() as u64).unwrap();
    assert_eq!(
        store.read_range(id, (blob::CHUNK - 1) as u64, 3).unwrap(),
        [42, 99, 42]
    );
    assert_eq!(store.read_range(id, u64::MAX, 2), Err(RANGE));
    let empty = store.put(&[][..], 0).unwrap();
    assert!(store.read_range(empty, 0, 0).unwrap().is_empty());
    let path = dir.path().join(format!("{id}.enc"));
    let mut file = OpenOptions::new().write(true).open(path).unwrap();
    file.seek(SeekFrom::End(-1)).unwrap();
    use std::io::Write;
    let last = fs::read(dir.path().join(format!("{id}.enc")))
        .unwrap()
        .pop()
        .unwrap();
    file.write_all(&[last ^ 1]).unwrap();
    assert_eq!(store.verify(|_| Ok(())), Err(INTEGRITY));
}
#[test]
fn failed_migration_rolls_back_schema_and_version() {
    let mut db = rusqlite::Connection::open_in_memory().unwrap();
    let initial = include_str!("../../migrations/001_core.sql");
    database::migrate(&mut db, &[initial]).unwrap();
    assert!(
        database::migrate(&mut db, &[initial, "CREATE TABLE partial(x); INVALID SQL;"]).is_err()
    );
    assert_eq!(
        db.pragma_query_value(None, "user_version", |r| r.get::<_, i32>(0))
            .unwrap(),
        1
    );
    let count: i32 = db
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE name='partial'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn abrupt_exit_keeps_committed_content_and_no_plaintext() {
    const CHILD_ROOT: &str = "CLOUDEA_TEST_CRASH_ROOT";
    const SAMPLE: &[u8] = include_bytes!("../../../public/specimen.pdf");
    let vault = Memory::default();
    vault.save(&Key::new([61; 32])).unwrap();
    if let Some(root) = std::env::var_os(CHILD_ROOT) {
        let store = Store::with_credential(Path::new(&root), &vault).unwrap();
        struct Interrupted(bool);
        impl std::io::Read for Interrupted {
            fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
                if self.0 {
                    std::process::exit(73);
                }
                self.0 = true;
                for (i, byte) in out.iter_mut().enumerate() {
                    *byte = SAMPLE[i % SAMPLE.len()];
                }
                Ok(out.len())
            }
        }
        store
            .blobs
            .put(Interrupted(false), (blob::CHUNK * 2) as u64)
            .unwrap();
        panic!("expected process exit");
    }
    let dir = tempfile::tempdir().unwrap();
    let store = Store::with_credential(dir.path(), &vault).unwrap();
    let id = store.blobs.put(SAMPLE, SAMPLE.len() as u64).unwrap();
    drop(store);
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "storage::tests::abrupt_exit_keeps_committed_content_and_no_plaintext",
        ])
        .env(CHILD_ROOT, dir.path())
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(73));
    let reopened = Store::with_credential(dir.path(), &vault).unwrap();
    assert_eq!(
        reopened.blobs.read_range(id, 0, SAMPLE.len()).unwrap(),
        SAMPLE
    );
    assert_eq!(reopened.blobs.verify(|_| Ok(())).unwrap(), 1);
    for entry in dir.path().join("documents").read_dir().unwrap() {
        let data = fs::read(entry.unwrap().path()).unwrap();
        assert!(!data.windows(8).any(|part| part == &SAMPLE[..8]));
    }
}
#[test]
fn library_dedup_attach_delete_and_recover() {
    use super::library::Metadata;
    let root = tempfile::tempdir().unwrap();
    let vault = Memory::default();
    let mut s = Store::with_credential(root.path(), &vault).unwrap();
    let pdf = include_bytes!("../../../public/specimen.pdf");
    let meta = || Metadata {
        title: "sample".into(),
        pages: Some(1),
        ..Default::default()
    };
    assert!(s.import(Some(b"not a pdf"), meta(), None).is_err());
    let first = s.import(Some(pdf), meta(), None).unwrap();
    assert!(s.import(Some(pdf), meta(), None).unwrap().duplicate);
    assert_eq!(s.blobs.verify(|_| Ok(())).unwrap(), 1);
    let doi = s
        .import(
            None,
            Metadata {
                title: "DOI title".into(),
                identifier: Some("10.1234/test".into()),
                ..Default::default()
            },
            None,
        )
        .unwrap();
    s.set_tags(&doi.id, vec!["methods".into()]).unwrap();
    let merged = s.import(Some(pdf), meta(), Some(&doi.id)).unwrap();
    assert_eq!(merged.id, first.id);
    let papers = s.papers().unwrap();
    assert_eq!(papers.len(), 1);
    assert_eq!(papers[0].tags, ["methods"]);
    assert_eq!(papers[0].identifier.as_deref(), Some("10.1234/test"));
    assert_eq!(s.read_pdf(&first.id, 0, pdf.len()).unwrap(), pdf);
    let db = &s.repository.0;
    db.execute("INSERT INTO vocabulary(id,word) VALUES('w','reader')", [])
        .unwrap();
    db.execute(
        "INSERT INTO vocabulary_sources(id,vocabulary_id,document_id,quote) VALUES('v','w',?1,'context')",
        [&first.id],
    )
    .unwrap();
    s.delete(&first.id, true).unwrap();
    assert!(!s.words().unwrap()[0].available);
    assert_eq!(s.blobs.verify(|_| Ok(())).unwrap(), 0);
    let next = s.import(Some(pdf), meta(), None).unwrap();
    let db = &s.repository.0;
    db.execute("INSERT INTO vocabulary(id,word) VALUES('w2','system')", [])
        .unwrap();
    db.execute(
        "INSERT INTO vocabulary_sources(id,vocabulary_id,document_id,quote) VALUES('v2','w2',?1,'context')",
        [&next.id],
    )
    .unwrap();
    s.delete(&next.id, false).unwrap();
    assert_eq!(s.words().unwrap().len(), 1);
    let abandoned = s.blobs.put(&pdf[..], pdf.len() as u64).unwrap();
    s.repository
        .0
        .execute(
            "INSERT INTO blob_cleanup VALUES(?1)",
            [abandoned.to_string()],
        )
        .unwrap();
    drop(s);
    let s = Store::with_credential(root.path(), &vault).unwrap();
    assert_eq!(s.blobs.verify(|_| Ok(())).unwrap(), 0);
}

#[test]
fn reading_ledger_and_difficulty_use_persisted_activity_and_real_dictionary() {
    use crate::parser::{Block, Parsed, Rect};
    let root = tempfile::tempdir().unwrap();
    let vault = Memory::default();
    let mut store = Store::with_credential(root.path(), &vault).unwrap();
    let document = store
        .import(
            Some(include_bytes!("../../../public/specimen.pdf")),
            library::Metadata {
                title: "statistics".into(),
                pages: Some(1),
                ..Default::default()
            },
            None,
        )
        .unwrap();
    store
        .record_reading("session", &document.id, 0, 5000)
        .unwrap();
    store
        .record_reading("session", &document.id, 0, 3500)
        .unwrap();
    assert!(store
        .record_reading("session", &document.id, 1, 1000)
        .is_err());
    store.change_idle_seconds(60).unwrap();
    assert!(store.change_idle_seconds(0).is_err());
    let text="The attention mechanism maps context based on the conditional distribution of a sequence. Although the experiments are expensive, this approach provides practical evidence about the efficiency of the framework in different conditions. The authors describe the attention mechanism and its robustness with several reference settings.";
    let rect = Rect {
        x: 0.1,
        y: 0.1,
        w: 0.8,
        h: 0.2,
    };
    store
        .save_ir(
            &document.id,
            Parsed {
                pages: 1,
                blocks: vec![Block {
                    id: "paragraph".into(),
                    page_index: 0,
                    text: text.into(),
                    rect,
                    kind: "paragraph".into(),
                    level: 0,
                    confidence: 0.9,
                    html_paragraph: None,
                    visual_region: None,
                    offsets: (0..text.chars().count() as u32).collect(),
                    lines: vec![(0, rect)],
                    sentences: vec![(0, text.chars().count() as u32)],
                }],
            },
        )
        .unwrap();
    drop(store);
    let store = Store::with_credential(root.path(), &vault).unwrap();
    let summary = serde_json::to_value(store.statistics().unwrap()).unwrap();
    assert_eq!(summary["activeMs"], 8500);
    assert_eq!(summary["idleSeconds"], 60);
    assert_eq!(summary["recent"][0]["id"], document.id);
    assert_eq!(summary["recent"][0]["activeMs"], 8500);
    assert_eq!(
        summary["days"].as_array().unwrap().last().unwrap()["activeMs"],
        8500
    );
    let dictionary = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/ecdict.db");
    let detail =
        serde_json::to_value(store.reading_detail(&document.id, &dictionary).unwrap()).unwrap();
    assert_eq!(detail["visitedPages"], 1);
    assert!(detail["difficulty"]["score"]
        .as_u64()
        .is_some_and(|value| value <= 100));
}

#[test]
fn folders_and_tags_preserve_documents_and_query_combined_scope() {
    use crate::storage::{
        collections::{Organize, Placement, Query},
        library::Metadata,
    };
    use serde_json::{json, to_value};
    let root = tempfile::tempdir().unwrap();
    let vault = Memory::default();
    let mut store = Store::with_credential(root.path(), &vault).unwrap();
    let parent = store.save_folder(None, "Methods".into(), None).unwrap();
    let child = store
        .save_folder(None, "Named systems".into(), Some(parent.clone()))
        .unwrap();
    assert_eq!(
        store
            .save_folder(Some(parent.clone()), "Methods".into(), Some(child.clone()))
            .unwrap_err()
            .code,
        "FOLDER_CYCLE"
    );
    assert_eq!(
        store
            .save_folder(None, "methods".into(), None)
            .unwrap_err()
            .code,
        "COLLECTION_NAME_EXISTS"
    );
    let tag = store
        .save_library_tag(None, "checked".into(), Some("mistBlue".into()))
        .unwrap();
    let other = store
        .save_library_tag(None, "translation".into(), None)
        .unwrap();
    let entry = store
        .import_organized(
            Some(include_bytes!("../../../public/specimen.pdf")),
            Metadata {
                title: "A method for robust reading".into(),
                pages: Some(1),
                ..Default::default()
            },
            None,
            Placement {
                folder_id: Some(child.clone()),
                tag_ids: vec![tag.clone()],
            },
        )
        .unwrap();
    let query = |scope: &str, tags: Vec<String>| -> Query {
        serde_json::from_value(
            json!({"scope":scope,"search":"robust","tagIds":tags,"offset":0,"sort":"recent"}),
        )
        .unwrap()
    };
    assert_eq!(
        to_value(
            store
                .query_library(query(&parent, vec![tag.clone(), other.clone()]))
                .unwrap()
        )
        .unwrap()["total"],
        0
    );
    let organize:Organize=serde_json::from_value(json!({"ids":[entry.id],"moveFolder":false,"folderId":null,"addTags":[other],"removeTags":[]})).unwrap();
    store.organize_documents(organize).unwrap();
    store.set_collapsed_folders(vec![parent.clone()]).unwrap();
    store
        .save_library_tag(Some(tag.clone()), "verified".into(), None)
        .unwrap();
    let item = to_value(
        store
            .query_library(query(&parent, vec![tag.clone(), other.clone()]))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(item["papers"][0]["folderId"], child);
    assert!(item["papers"][0]["tags"]
        .as_array()
        .unwrap()
        .contains(&json!("verified")));
    store.delete_library_tag(&tag).unwrap();
    store.delete_folder(&parent).unwrap();
    drop(store);
    let store = Store::with_credential(root.path(), &vault).unwrap();
    assert_eq!(
        store.paper(&entry.id).unwrap().folder_id.as_deref(),
        Some(child.as_str())
    );
    assert_eq!(store.paper(&entry.id).unwrap().tags, ["translation"]);
    assert_eq!(
        to_value(store.library_sidebar("all").unwrap()).unwrap()["folders"][0]["parentId"],
        serde_json::Value::Null
    );
    assert_eq!(store.read_pdf(&entry.id, 0, 5).unwrap(), b"%PDF-");
}

#[test]
fn annotation_save_deduplication_and_restore_are_source_scoped() {
    use super::annotations::{Color, MarkSelection};
    use serde_json::{json, to_value};
    let root = tempfile::tempdir().unwrap();
    let vault = Memory::default();
    let mut store = Store::with_credential(root.path(), &vault).unwrap();
    let bytes = include_bytes!("../../../public/specimen.pdf");
    let paper = store
        .import(
            Some(bytes),
            library::Metadata {
                title: "marks".into(),
                pages: Some(2),
                ..Default::default()
            },
            None,
        )
        .unwrap();
    let rect = json!({"x":0.1,"y":0.2,"w":0.3,"h":0.05});
    let spans = |last| -> Vec<MarkSelection> {
        serde_json::from_value(json!([{
            "selection":{"pageIndex":0,"quote":"Reading","regions":[rect]},"pdfRegions":[rect],"prefix":"","suffix":" in context"
        },{
            "selection":{"pageIndex":last,"quote":"Context","regions":[rect]},"pdfRegions":[rect]
        }])).unwrap()
    };
    assert!(store
        .create_annotation(&paper.id, spans(2), Some(Color::Rose), None)
        .is_err());
    let create = to_value(
        store
            .create_annotation(&paper.id, spans(1), Some(Color::Rose), None)
            .unwrap(),
    )
    .unwrap();
    let mark = create["record"]["id"].as_str().unwrap();
    assert_eq!(create["record"]["spans"].as_array().unwrap().len(), 2);
    let edit = to_value(
        store
            .create_annotation(&paper.id, spans(1), None, Some("标注".into()))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(edit["record"]["id"], mark);
    assert_eq!(edit["record"]["color"], "rose");
    assert!(store
        .update_annotation("other", mark, None, Some("wrong document".into()))
        .is_err());
    drop(store);
    let store = Store::with_credential(root.path(), &vault).unwrap();
    let rows = to_value(store.list_annotations(&paper.id).unwrap()).unwrap();
    assert_eq!(rows[0]["note"], "标注");
    assert_eq!(store.read_pdf(&paper.id, 0, bytes.len()).unwrap(), bytes);
    store.delete_annotation(&paper.id, mark).unwrap();
    assert!(store.list_annotations(&paper.id).unwrap().is_empty());
}

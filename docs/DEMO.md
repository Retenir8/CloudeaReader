# CloudeaReader 中文实录演示

使用十篇真实论文录制 Windows 桌面应用。视频包含普通话 TTS 和内嵌中文字幕。

[GitHub 发布页](https://github.com/Retenir8/CloudeaReader/releases/tag/v1.0.0-rc.2) · [下载 MP4](https://github.com/Retenir8/CloudeaReader/releases/download/v1.0.0-rc.2/CloudeaReader_Demo_zh-CN.mp4) · [下载独立字幕](https://github.com/Retenir8/CloudeaReader/releases/download/v1.0.0-rc.2/CloudeaReader_Demo_zh-CN.srt)

模型片段使用本地模型。精读草稿由演示操作组织，AI 自动生成暂缓。OCR 使用本地 Tesseract，扫描演示页是下列 SQuAD 论文首页的栅格副本。

## 章节与台词

| 时间 | 功能 | 普通话旁白 |
| --- | --- | --- |
| 00:00:00 | 10 篇真实论文 | 这是 Cloudea Reader。演示书架收录十篇真实论文，按检索、语言模型、数据集与评测归档。 |
| 00:00:11 | 文件夹与标签 | 可以在文件夹里叠加标签和关键词。切回全部文献，就能恢复整个书架。 |
| 00:00:21 | 全库正文搜索 | 建立全文索引后，切到正文搜索。点开命中条目，可以从书架跳回论文原文。 |
| 00:00:34 | 原版 PDF 与重排 | 原版保留论文版式，重排把正文放进更适合连续阅读的栏宽。两种模式都可以回到原文。 |
| 00:00:45 | 文内全文搜索 | 打开文内查找，输入关键词，使用上下箭头在匹配项之间移动。 |
| 00:00:53 | 目录、书签与历史 | 导航卡把目录、书签和跳转历史放在一起。给当前页加个书签，下次可以直接回来。 |
| 00:01:05 | 高光、批注与回溯 | 选中文字后可以高光、查词或写批注。高光有四种颜色，点开批注可编辑并回到原文。 |
| 00:01:17 | 图片与表格定位 | 阅读中可以点击图表引用，在旁边放大查看图片或表格，中央正文保持原来的宽度。 |
| 00:01:29 | 中英翻译与缓存 | 翻译可以限定选区、段落或章节。确认实际发送的范围后才开始，已保存的译文可回看。 |
| 00:01:41 | 导出带标注的 PDF 副本 | 从阅读设置导出带标注的副本。可以选择导出的内容，原始论文仍在资料库里。 |
| 00:01:51 | 标签页与双文献对照 | 切换文献标签时会保留各自的位置。把另一篇加入对照，两篇论文可以并排阅读。 |
| 00:02:01 | 本地离线扫描识别 | 这页是从真实论文制作的扫描示例。用本地识别恢复文字层，识别完成后即可复制或查找。 |
| 00:02:13 | 可拖动的金毛伴读 | 金毛可以拖到顺手的位置。气泡提供对话记录和学术阅读技能，可围绕当前论文继续追问。 |
| 00:02:26 | 学术技能与发送确认 | 在学术技能中选择任务和证据范围。确认页会列出文献内容和目标模型，供你核对。 |
| 00:02:37 | 单篇论文精读报告 | 精读报告把架构图、组件、数据流、数据集和原文证据放在一起。可以整理和保存加密草稿。 |
| 00:02:50 | 阅读设置与快捷键 | 在设置中可以自定义快捷键和阅读外观。阅读时按住控制键滚动鼠标，可以平滑缩放。 |
| 00:03:01 | 离线授权与加密备份 | 本地阅读开箱可用。远程模型需要配置和授权，资料库可以通过独立口令导出加密备份。 |
| 00:03:12 | 生词与阅读统计 | 查到的词可以收进生词本，阅读统计会汇总有效时长。在发布页可以找到下载、文档和论文来源。 |

## 演示论文与署名

论文来自 ACL Anthology。视频所用片段有裁切、放大、加标注及一页栅格化演示。原始论文、作者与发表来源见下表。[ACL 版权说明](https://aclanthology.org/faq/copyright/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

| 文件夹 | 论文 | 作者 |
| --- | --- | --- |
| RAG 与检索 | [Retrieval Augmented Generation or Long-Context LLMs? A Comprehensive Study and Hybrid Approach](https://aclanthology.org/2024.emnlp-industry.66/) | Zhuowan Li, Cheng Li, Mingyang Zhang, Qiaozhu Mei, Michael Bendersky |
| RAG 与检索 | [Dense Passage Retrieval for Open-Domain Question Answering](https://aclanthology.org/2020.emnlp-main.550/) | Vladimir Karpukhin, Barlas Oguz, Sewon Min, Patrick Lewis, Ledell Wu, Sergey Edunov, Danqi Chen, Wen-tau Yih |
| RAG 与检索 | [Sentence-BERT: Sentence Embeddings using Siamese BERT-Networks](https://aclanthology.org/D19-1410/) | Nils Reimers, Iryna Gurevych |
| 语言模型 | [BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding](https://aclanthology.org/N19-1423/) | Jacob Devlin, Ming-Wei Chang, Kenton Lee, Kristina Toutanova |
| 语言模型 | [BART: Denoising Sequence-to-Sequence Pre-training for Natural Language Generation, Translation, and Comprehension](https://aclanthology.org/2020.acl-main.703/) | Mike Lewis, Yinhan Liu, Naman Goyal, Marjan Ghazvininejad, Abdelrahman Mohamed, Omer Levy, Veselin Stoyanov, Luke Zettlemoyer |
| 语言模型 | [Unsupervised Cross-lingual Representation Learning at Scale](https://aclanthology.org/2020.acl-main.747/) | Alexis Conneau, Kartikay Khandelwal, Naman Goyal, Vishrav Chaudhary, Guillaume Wenzek, Francisco Guzmán, Édouard Grave, Myle Ott, Luke Zettlemoyer, Veselin Stoyanov |
| 数据集与评测 | [HotpotQA: A Dataset for Diverse, Explainable Multi-hop Question Answering](https://aclanthology.org/D18-1259/) | Zhilin Yang, Peng Qi, Saizheng Zhang, Yoshua Bengio, William Cohen, Ruslan Salakhutdinov, Christopher D. Manning |
| 数据集与评测 | [Natural Questions: A Benchmark for Question Answering Research](https://aclanthology.org/Q19-1026/) | Tom Kwiatkowski, Jennimaria Palomaki, Olivia Redfield, Michael Collins, Ankur Parikh, Chris Alberti, Danielle Epstein, Illia Polosukhin, Jacob Devlin, Kenton Lee, Kristina Toutanova, Llion Jones, Matthew Kelcey, Ming-Wei Chang, Andrew M. Dai, Jakob Uszkoreit, Quoc Le, Slav Petrov |
| 数据集与评测 | [Know What You Don’t Know: Unanswerable Questions for SQuAD](https://aclanthology.org/P18-2124/) | Pranav Rajpurkar, Robin Jia, Percy Liang |
| 数据集与评测 | [What Have We Achieved on Text Summarization?](https://aclanthology.org/2020.emnlp-main.33/) | Dandan Huang, Leyang Cui, Sen Yang, Guangsheng Bao, Kun Wang, Jun Xie, Yue Zhang |

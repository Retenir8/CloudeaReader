import type { SkillResult } from "./ai";

const roles: Record<string, string> = {
  subject: "主语",
  predicate: "谓语",
  object: "宾语",
  modifier: "修饰成分",
  clause: "从句",
  other: "其他",
};

function Syntax({
  text,
  spans,
}: {
  text: string;
  spans: SkillResult["syntax"];
}) {
  const points = Array.from(text);
  return (
    <blockquote className="skill-syntax">
      {spans.map(({ start, end, role }, index) => (
        <span key={start}>
          {points.slice(spans[index - 1]?.end ?? 0, start).join("")}
          <mark data-role={role} title={roles[role]}>
            {points.slice(start, end).join("")}
          </mark>
        </span>
      ))}
      {points.slice(spans.at(-1)?.end ?? 0).join("")}
    </blockquote>
  );
}

function Section({
  label,
  value,
  syntax,
}: SkillResult["sections"][number] & { syntax: SkillResult["syntax"] }) {
  if (typeof value === "string") {
    if (label === "原句" && syntax.length)
      return <Syntax text={value} spans={syntax} />;
    if (label === "公式")
      return <pre className="skill-formula">{value || "未知"}</pre>;
    return <p>{value || "未知"}</p>;
  }
  if (!value.length) return <p>未知</p>;
  if (value.every((item) => typeof item === "string")) {
    return (
      <ul>
        {value.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    );
  }
  return (
    <div className="skill-records">
      {value.map((record, index) => (
        <dl key={index}>
          {Object.entries(record).map(([name, item]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                {Array.isArray(item)
                  ? item.join("、") || "未知"
                  : item || "未知"}
              </dd>
            </div>
          ))}
        </dl>
      ))}
    </div>
  );
}

export function SkillAnswer({ result }: { result: SkillResult }) {
  return (
    <section className="skill-answer" aria-label={result.title}>
      <strong>{result.title}</strong>
      {result.visualAccess && (
        <small>
          {result.visualAccess === "image"
            ? "基于已确认的局部图像和文字"
            : "仅依据图注或文字"}
        </small>
      )}
      {!result.structured && <small>未能验证结构，显示模型原始文字。</small>}
      {result.sections.map(({ label, value }) => (
        <div key={label}>
          <h4>{label}</h4>
          <Section label={label} value={value} syntax={result.syntax} />
        </div>
      ))}
    </section>
  );
}

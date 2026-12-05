/**
 * Normalised skill taxonomy.
 *
 * Two jobs that say "JS" and "JavaScript" must resolve to one skill, or
 * filtering is useless. Aliases are matched case-insensitively on word
 * boundaries; short or ambiguous aliases carry `strict: true`, which requires
 * an exact-case or clearly-delimited match so that "R" does not fire on every
 * capital R in the page and "Go" does not fire on "go to the careers page".
 */

export interface SkillDefinition {
  id: string;
  name: string;
  category: SkillCategory;
  /** Alternative spellings. The canonical name is always matched too. */
  aliases: string[];
  /**
   * Require a stricter match. Used for one- and two-character names, and for
   * words with a common English meaning.
   */
  strict?: boolean;
}

export type SkillCategory =
  | "frontend"
  | "backend"
  | "data"
  | "ml"
  | "devops"
  | "mobile"
  | "software-engineering"
  | "security"
  | "design"
  | "product"
  | "business";

export const SKILL_CATEGORIES: { id: SkillCategory; label: string }[] = [
  { id: "frontend", label: "Frontend" },
  { id: "backend", label: "Backend" },
  { id: "data", label: "Data" },
  { id: "ml", label: "Machine Learning" },
  { id: "devops", label: "DevOps" },
  { id: "mobile", label: "Mobile" },
  { id: "software-engineering", label: "Software Engineering" },
  { id: "security", label: "Security" },
  { id: "design", label: "Design" },
  { id: "product", label: "Product" },
  { id: "business", label: "Business" },
];

export const SKILLS: SkillDefinition[] = [
  /* ------------------------------- frontend ------------------------------ */
  { id: "javascript", name: "JavaScript", category: "frontend", aliases: ["js", "ecmascript", "es6", "es2015", "vanilla js"] },
  { id: "typescript", name: "TypeScript", category: "frontend", aliases: ["ts"], strict: true },
  { id: "react", name: "React", category: "frontend", aliases: ["react.js", "reactjs"] },
  { id: "nextjs", name: "Next.js", category: "frontend", aliases: ["next.js", "nextjs", "next js"] },
  { id: "vue", name: "Vue", category: "frontend", aliases: ["vue.js", "vuejs"] },
  { id: "angular", name: "Angular", category: "frontend", aliases: ["angularjs", "angular.js"] },
  { id: "svelte", name: "Svelte", category: "frontend", aliases: ["sveltekit"] },
  { id: "html", name: "HTML", category: "frontend", aliases: ["html5"] },
  { id: "css", name: "CSS", category: "frontend", aliases: ["css3", "scss", "sass", "tailwind", "tailwindcss"] },
  { id: "redux", name: "Redux", category: "frontend", aliases: [] },
  { id: "webpack", name: "Webpack", category: "frontend", aliases: ["vite", "bundler"] },

  /* -------------------------------- backend ------------------------------ */
  { id: "nodejs", name: "Node.js", category: "backend", aliases: ["node", "node.js", "nodejs"] },
  { id: "express", name: "Express", category: "backend", aliases: ["express.js", "expressjs"] },
  { id: "rest-api", name: "REST APIs", category: "backend", aliases: ["rest", "restful", "api development", "apis", "web services"] },
  { id: "graphql", name: "GraphQL", category: "backend", aliases: ["graph ql"] },
  { id: "python", name: "Python", category: "backend", aliases: ["py"], strict: true },
  { id: "java", name: "Java", category: "backend", aliases: [] },
  { id: "spring", name: "Spring", category: "backend", aliases: ["spring boot", "springboot"] },
  { id: "golang", name: "Go", category: "backend", aliases: ["golang"], strict: true },
  { id: "rust", name: "Rust", category: "backend", aliases: [] },
  { id: "csharp", name: "C#", category: "backend", aliases: ["c sharp", ".net", "dotnet", "asp.net"] },
  { id: "cpp", name: "C++", category: "backend", aliases: ["cpp", "c plus plus"] },
  { id: "c", name: "C", category: "backend", aliases: [], strict: true },
  { id: "php", name: "PHP", category: "backend", aliases: ["laravel"] },
  { id: "ruby", name: "Ruby", category: "backend", aliases: ["rails", "ruby on rails"] },
  { id: "django", name: "Django", category: "backend", aliases: ["flask", "fastapi"] },
  { id: "microservices", name: "Microservices", category: "backend", aliases: ["micro-services"] },

  /* --------------------------------- data -------------------------------- */
  { id: "sql", name: "SQL", category: "data", aliases: ["structured query language"] },
  { id: "postgresql", name: "PostgreSQL", category: "data", aliases: ["postgres", "psql", "postgre sql"] },
  { id: "mysql", name: "MySQL", category: "data", aliases: ["mariadb"] },
  { id: "mongodb", name: "MongoDB", category: "data", aliases: ["mongo"] },
  { id: "redis", name: "Redis", category: "data", aliases: [] },
  { id: "excel", name: "Excel", category: "data", aliases: ["microsoft excel", "ms excel", "spreadsheets"] },
  { id: "pandas", name: "Pandas", category: "data", aliases: ["numpy"] },
  { id: "statistics", name: "Statistics", category: "data", aliases: ["statistical analysis", "stats"] },
  { id: "data-analysis", name: "Data Analysis", category: "data", aliases: ["data analytics", "analytics"] },
  { id: "tableau", name: "Tableau", category: "data", aliases: ["power bi", "powerbi", "looker"] },
  { id: "spark", name: "Spark", category: "data", aliases: ["apache spark", "pyspark", "hadoop"] },
  { id: "etl", name: "ETL", category: "data", aliases: ["data pipelines", "elt", "airflow"] },

  /* ---------------------------------- ml --------------------------------- */
  { id: "machine-learning", name: "Machine Learning", category: "ml", aliases: ["ml", "deep learning"], strict: true },
  { id: "scikit-learn", name: "Scikit-learn", category: "ml", aliases: ["sklearn", "scikit learn"] },
  { id: "pytorch", name: "PyTorch", category: "ml", aliases: ["torch"] },
  { id: "tensorflow", name: "TensorFlow", category: "ml", aliases: ["tf", "keras"] },
  { id: "nlp", name: "NLP", category: "ml", aliases: ["natural language processing"] },
  { id: "computer-vision", name: "Computer Vision", category: "ml", aliases: ["cv", "opencv"], strict: true },
  { id: "llm", name: "LLMs", category: "ml", aliases: ["large language models", "generative ai", "genai"] },

  /* -------------------------------- devops ------------------------------- */
  { id: "linux", name: "Linux", category: "devops", aliases: ["unix", "ubuntu", "bash", "shell scripting"] },
  { id: "docker", name: "Docker", category: "devops", aliases: ["containers", "containerisation", "containerization"] },
  { id: "kubernetes", name: "Kubernetes", category: "devops", aliases: ["k8s"] },
  { id: "cicd", name: "CI/CD", category: "devops", aliases: ["ci/cd", "continuous integration", "continuous delivery", "github actions", "jenkins"] },
  { id: "aws", name: "AWS", category: "devops", aliases: ["amazon web services", "ec2", "s3"] },
  { id: "gcp", name: "GCP", category: "devops", aliases: ["google cloud", "google cloud platform"] },
  { id: "azure", name: "Azure", category: "devops", aliases: ["microsoft azure"] },
  { id: "cloud", name: "Cloud", category: "devops", aliases: ["cloud computing", "cloud infrastructure"] },
  { id: "terraform", name: "Terraform", category: "devops", aliases: ["infrastructure as code", "iac", "pulumi"] },

  /* -------------------------------- mobile ------------------------------- */
  { id: "android", name: "Android", category: "mobile", aliases: ["android development"] },
  { id: "ios", name: "iOS", category: "mobile", aliases: ["swift", "swiftui"] },
  { id: "flutter", name: "Flutter", category: "mobile", aliases: ["dart"] },
  { id: "react-native", name: "React Native", category: "mobile", aliases: ["react-native"] },
  { id: "kotlin", name: "Kotlin", category: "mobile", aliases: [] },

  /* -------------------------- software engineering ----------------------- */
  { id: "dsa", name: "DSA", category: "software-engineering", aliases: ["data structures", "algorithms", "data structures and algorithms", "problem solving"] },
  { id: "oop", name: "OOP", category: "software-engineering", aliases: ["object oriented programming", "object-oriented programming", "object oriented design"] },
  { id: "dbms", name: "DBMS", category: "software-engineering", aliases: ["database management", "databases"] },
  { id: "git", name: "Git", category: "software-engineering", aliases: ["github", "gitlab", "version control"] },
  { id: "operating-systems", name: "Operating Systems", category: "software-engineering", aliases: ["os fundamentals"] },
  { id: "computer-networks", name: "Computer Networks", category: "software-engineering", aliases: ["networking", "tcp/ip"] },
  { id: "system-design", name: "System Design", category: "software-engineering", aliases: ["distributed systems", "scalability"] },
  { id: "testing", name: "Testing", category: "software-engineering", aliases: ["unit testing", "jest", "pytest", "test automation", "qa"] },

  /* ------------------------------- security ------------------------------ */
  { id: "security", name: "Security", category: "security", aliases: ["cybersecurity", "cyber security", "infosec", "application security"] },
  { id: "cryptography", name: "Cryptography", category: "security", aliases: ["crypto", "encryption"] },
  { id: "pentesting", name: "Penetration Testing", category: "security", aliases: ["pen testing", "ethical hacking", "ctf"] },

  /* -------------------------------- design ------------------------------- */
  { id: "figma", name: "Figma", category: "design", aliases: ["sketch", "adobe xd"] },
  { id: "ui-design", name: "UI Design", category: "design", aliases: ["user interface design", "visual design"] },
  { id: "ux-design", name: "UX Design", category: "design", aliases: ["user experience", "ux research", "usability"] },
  { id: "design-systems", name: "Design Systems", category: "design", aliases: ["component library"] },

  /* ------------------------------- product ------------------------------- */
  { id: "product-management", name: "Product Management", category: "product", aliases: ["product thinking", "roadmapping"] },
  { id: "agile", name: "Agile", category: "product", aliases: ["scrum", "kanban", "sprint planning"] },

  /* ------------------------------- business ------------------------------ */
  { id: "communication", name: "Communication", category: "business", aliases: ["communication skills", "written communication", "verbal communication"] },
  { id: "project-management", name: "Project Management", category: "business", aliases: ["stakeholder management"] },
  { id: "marketing", name: "Marketing", category: "business", aliases: ["digital marketing", "seo", "content marketing"] },
  { id: "sales", name: "Sales", category: "business", aliases: ["business development", "bd"] },
];

export const SKILL_BY_ID = new Map(SKILLS.map((s) => [s.id, s]));

/** Alias (lowercased) -> skill. Longest aliases first, so "react native" wins over "react". */
interface AliasEntry {
  term: string;
  skill: SkillDefinition;
  strict: boolean;
}

export const ALIAS_INDEX: AliasEntry[] = SKILLS.flatMap((skill) => [
  { term: skill.name.toLowerCase(), skill, strict: skill.strict ?? false },
  ...skill.aliases.map((alias) => ({
    term: alias.toLowerCase(),
    skill,
    strict: skill.strict ?? false,
  })),
]).sort((a, b) => b.term.length - a.term.length);

/** Resolves a free-text term to a canonical skill, or null. */
export function resolveSkill(term: string): SkillDefinition | null {
  const needle = term.trim().toLowerCase();
  if (!needle) return null;
  return ALIAS_INDEX.find((entry) => entry.term === needle)?.skill ?? null;
}

/**
 * Regex for one alias.
 *
 * Skill names contain regex metacharacters (C++, C#, Next.js) so the term is
 * escaped, then wrapped in boundaries that work for symbol-containing names —
 * `\b` does not fire after "+" or "#".
 *
 * `strict` additionally rejects a neighbouring hyphen, because short names
 * are routinely part of an unrelated compound: "C-level", "Go-to-market",
 * "ML-powered" would all otherwise register as skills.
 */
export function aliasPattern(term: string, strict = false): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startsWithWord = /^[a-z0-9]/i.test(term);
  const endsWithWord = /[a-z0-9]$/i.test(term);

  const extra = strict ? "\\-" : "";

  const prefix = startsWithWord
    ? `(?<![a-z0-9+#.${extra}])`
    : `(?<![a-z0-9${extra}])`;
  const suffix = endsWithWord
    ? `(?![a-z0-9+#${extra}])`
    : `(?![a-z0-9${extra}])`;

  return new RegExp(`${prefix}${escaped}${suffix}`, "gi");
}

/** The vocabulary exposed by the /api/skills endpoint. */
export function skillCatalog() {
  return SKILLS.map((skill) => ({
    id: skill.id,
    name: skill.name,
    category: skill.category,
    aliases: skill.aliases,
  }));
}

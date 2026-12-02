//! Files that tools run on their own (build scripts, hooks, shell rc files): writing one is how code runs later.

const NAMES: &[&str] = &[
	"package.json",
	"makefile",
	"gnumakefile",
	"build.rs",
	"cargo.toml",
	"pyproject.toml",
	"setup.py",
	"setup.cfg",
	"tox.ini",
	"noxfile.py",
	"conftest.py",
	"dockerfile",
	"containerfile",
	"compose.yml",
	"compose.yaml",
	"justfile",
	".justfile",
	"taskfile.yml",
	"taskfile.yaml",
	"rakefile",
	"gemfile",
	"build.gradle",
	"build.gradle.kts",
	"settings.gradle",
	"settings.gradle.kts",
	"gradlew",
	"pom.xml",
	"cmakelists.txt",
	"meson.build",
	".envrc",
	".pre-commit-config.yaml",
	"lefthook.yml",
	".gitattributes",
	".gitmodules",
	".yarnrc",
	".yarnrc.yml",
	".pnpmfile.cjs",
	".bashrc",
	".bash_profile",
	".profile",
	".zshrc",
	".zshenv",
	".zprofile",
];
const DIRS: &[&str] = &[".github", ".vscode", ".idea", ".devcontainer", ".husky"];

/// `rel` is `/`-separated and relative to an allowed folder.
pub fn is_autorun(rel: &str) -> bool {
	let segs: Vec<String> = rel.split('/').map(|s| s.to_ascii_lowercase()).collect();
	let Some(name) = segs.last() else { return false };
	let dirs = &segs[..segs.len() - 1];
	if dirs.iter().any(|d| DIRS.contains(&d.as_str())) || DIRS.contains(&name.as_str()) {
		return true;
	}
	if dirs.windows(2).any(|w| w[0] == ".git" && w[1] == "info")
		|| (dirs.last().map(String::as_str) == Some(".cargo") && (name == "config" || name == "config.toml"))
	{
		return true;
	}
	NAMES.contains(&name.as_str())
		|| name.ends_with(".mk")
		|| (name.starts_with("docker-compose") && (name.ends_with(".yml") || name.ends_with(".yaml")))
}

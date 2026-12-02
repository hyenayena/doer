fn main() {
	std::process::exit(yena_doer::cli::main(std::env::args().skip(1).collect()));
}

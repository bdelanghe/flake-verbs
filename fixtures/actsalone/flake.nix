{
  # Four imported modules; nothing here sets an option of any of them.
  inputs.acts.url = "github:o/acts";
  inputs.starts.url = "github:o/starts";
  inputs.pulls.url = "github:o/pulls";
  inputs.waits.url = "github:o/waits";
  outputs = { self, acts, starts, pulls, waits }: {
    homeConfigurations.me = {
      modules = [
        "${acts}/acts.nix"
        "${starts}/starts.nix"
        "${pulls}/pulls.nix"
        "${waits}/waits.nix"
      ];
    };
  };
}

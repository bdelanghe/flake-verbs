{
  # One input, two imported modules; only the second one's option is set.
  inputs.dx.url = "github:o/dx";
  outputs = { self, dx }: {
    homeConfigurations.me = {
      modules = [
        "${dx}/alpha.nix"
        "${dx}/beta.nix"
        { programs.beta.enable = true; }
      ];
    };
  };
}

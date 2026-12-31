{
  # `parts` is used by its quoted name; `dead` is only mentioned in a string.
  inputs."parts".url = "github:hercules-ci/flake-parts";
  inputs."dead".url = "github:nix-community/home-manager";
  outputs = inputs: {
    lib = inputs."parts".lib;
    note = "dead";
  };
}

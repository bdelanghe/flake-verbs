{
  inputs = {
    utils.url = "github:o/utils";
    # Nothing in the outputs names `systems`; `utils` takes it by follows.
    systems.url = "github:o/systems";
    utils.inputs.systems.follows = "systems";
    # `alone` ties two of its OWN inputs together. That is no use of `alone`.
    alone.url = "github:o/alone";
    dead.url = "github:o/dead";
  };
  outputs = { self, utils, ... }: { lib = utils.lib; };
}

{ config, lib, ... }:
let cfg = config.programs.beta; in
{
  options.programs.beta.enable = lib.mkEnableOption "beta";
  config = lib.mkIf cfg.enable { };
}

{ config, lib, ... }:
let cfg = config.programs.alpha; in
{
  options.programs.alpha.enable = lib.mkEnableOption "alpha";
  config = lib.mkIf cfg.enable { };
}

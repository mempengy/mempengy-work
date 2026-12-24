-- A chat a feature runs for another chat is an `agent`, whichever feature it is; the huddle's members were `member`s.
UPDATE `threads` SET `kind` = 'agent' WHERE `kind` = 'member';

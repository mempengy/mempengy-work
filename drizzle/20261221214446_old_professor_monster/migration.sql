-- Custom SQL migration file, put your code below! --
UPDATE comments SET author = 'persona' WHERE author = 'agent';

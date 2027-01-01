# Loaded into every latexmk run with -r. latexmk puts names taken from the document and from its
# .log, .aux and .bcf files into shell command lines inside double quotes, where ` $ and " still
# work, and opens .aux files with Perl's two-argument open, where a trailing | runs the name as a
# command. TeX's -no-shell-escape does not cover either. This checks the names first.
no warnings;
{
    my @wrapped = qw( Run_subst kpsewhich do_cusdep parse_aux1 );
    foreach my $name (@wrapped) {
        die "WORKSHOP-GUARD-UNSUPPORTED $name\n" if !defined &{"main::$name"};
    }
    my %original = map { $_ => \&{"main::$_"} } @wrapped;

    my $unsafe = sub {
        foreach my $name (@_) {
            next if !defined $name;
            return 1 if $name =~ /[`"\$\x00-\x1f\x7f]/ || $name =~ /^\s*[-&|<>+]/ || $name =~ /\|\s*$/;
            # latexmk uses \ only in Windows paths.
            return 1 if $^O ne 'MSWin32' && $name =~ /\\/;
        }
        return 0;
    };
    my $require_safe = sub {
        foreach my $name (@_) {
            next if !$unsafe->($name);
            $name =~ s/[\x00-\x1f\x7f]/?/g;
            die "WORKSHOP-REFUSED-NAME $name\n";
        }
    };
    my $rule_names = sub {
        return ( ( map { $_ ? $$_ : undef } $Psource, $Pdest, $Pbase ),
                 $texfile_name, $root_filename, $tex_basename );
    };

    *{'main::Run_subst'} = sub {
        # Without $quote_filenames the names are not even quoted, so checking them is not enough.
        die "WORKSHOP-GUARD-UNSUPPORTED quote\n" if $quote ne '"';
        # Arguments: command, message, options, source, dest, base.
        $require_safe->( @_[3 .. 5], $rule_names->() );
        # "$make <file>" is the one command latexmk writes a document's file name into itself.
        if ( defined $_[0] && defined $make && index( $_[0], "$make $quote" ) == 0 ) {
            my $target = substr( $_[0], length("$make $quote") );
            $target =~ s/\Q$quote\E$//;
            $require_safe->($target);
        }
        return $original{Run_subst}->(@_);
    };
    # A user's own rule usually passes these names on to system().
    *{'main::do_cusdep'} = sub {
        $require_safe->( $rule_names->() );
        return $original{do_cusdep}->(@_);
    };
    # An unsafe name is simply not found. Arguments with a leading dash are not even quoted.
    *{'main::kpsewhich'} = sub {
        my @names = grep { /^-/ ? /^-[\w=.,\/-]*$/ : !$unsafe->($_) } @_;
        return () if !grep { !/^-/ } @names;
        return $original{kpsewhich}->(@names);
    };
    *{'main::parse_aux1'} = sub {
        return 0 if $unsafe->( $_[0] );
        return $original{parse_aux1}->(@_);
    };

    # Before 4.82 latexmk takes a file of the same size as unchanged when it was written again within
    # a second, and a rebuild that starts from earlier files then keeps an old citation. So what was
    # written since latexmk started is always compared by content.
    my $fdb_get = \&main::fdb_get;
    *{'main::fdb_get'} = sub {
        delete $fdb_current{ $_[0] } if ( ( stat $_[0] )[9] || 0 ) >= $^T;
        return $fdb_get->(@_);
    } if defined &main::fdb_get;

    # Biber reads biber.conf from the document's folder, and that file can name any output path.
    if ( defined $biber && $biber !~ /^\s*(?:NONE|internal)\b/ && $biber !~ /--noconf|--configfile/ ) {
        $biber .= ' --noconf' if $biber !~ s/%O/--noconf %O/;
    }
}
1;

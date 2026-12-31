"""Word lists for the keyword rules (V25a), written as ``word_key`` gives them: lower case, no punctuation."""

_INDONESIAN = """
yang dan atau dengan untuk dari pada kepada dalam oleh karena sebab sehingga supaya agar jika jikalau kalau kalo bila
apabila ketika saat sambil selama sejak sampai sampe hingga tentang seperti kayak sebagai terhadap antara
tanpa tetapi tapi namun melainkan sedangkan padahal walaupun meskipun biarpun maka lalu lantas kemudian terus trus
ini itu tersebut begini begitu gini gitu sini situ sana disini disitu disana nih tuh
saya aku gue gua kamu anda lu loe elo dia ia beliau kita kami mereka kalian nya
apa siapa kapan mana dimana kemana darimana mengapa kenapa bagaimana gimana berapa apakah
ada adalah ialah yaitu yakni merupakan akan sudah udah telah sedang lagi masih belum pernah bisa dapat harus mau ingin
pengen boleh perlu jadi menjadi jadinya tidak nggak enggak gak ngga engga tak bukan jangan
juga saja aja hanya cuma cuman sangat sekali banget lebih paling agak cukup sangatlah terlalu semua setiap tiap para
sang suatu sebuah seorang beberapa banyak lain lainnya sama sendiri punya bagi buat biar soal hal
memang emang mungkin pasti tentu tentunya sebenarnya sebenernya sebetulnya pokoknya makanya misalnya maksudnya
artinya katanya akhirnya ternyata rupanya justru malah bahkan apalagi langsung tadi nanti sekarang
bahwa setelah sebelum sesudah terutama seumpama menurut menurutku menurutmu kayaknya sepertinya kemarin apapun siapapun
soalnya sebaliknya sungguh bener benar bakal bakalan pake pakai macem macam bikin nge
silakan silahkan tahu tau bilang
tiba tibatiba masing masingmasing kadang kadangkadang seolah seolaholah seakan seakanakan samasama benarbenar
betulbetul kirakira sewaktuwaktu mudahmudahan alihalih bagaikan
di ke si ya eh oh ah ga gk tu
dong deh sih kan kok lho loh yah iya oke nah wah eh ayo yuk pun lah kah toh
aduh waduh astaga anjir hehe hehehe hehehehe haha hahaha hahahaha pak bang mas mbak bro guys
"""

_ENGLISH = """
the and but nor for yet with without from into onto over under about above below after before during between through
against because since until while when where why how what which who whom whose that this these those there here than
then thus though although unless whether you your yours she her hers him his its our ours they them their theirs mine
myself yourself himself herself itself ourselves themselves are was were been being have has had having does did doing
done will would shall should can could may might must not dont doesnt didnt isnt arent wasnt werent wont cant couldnt
wouldnt shouldnt very too also just only even still already again ever never more most much many some any all both each
every few other another such same own one ones now yes yeah okay like get got gets getting gonna wanna gotta lets
i he we it me my us is am as at be by do go if in no of on or so to up
thats its ive youre were theyre hes shes theres whats youll theyll itll thatll weve youve theyve havent hasnt hadnt
couldve shouldve wouldve mightve mustve
out off down really actually basically
"""

# Endings that leave a function word what it is: "itulah", "apakah", "siapapun", "bukannya".
FUNCTION_ENDINGS = ("lah", "kah", "pun", "nya")
# What follows the apostrophe in "I'll", "you've", "they're", "she'd", "that's", "I'm".
CONTRACTION_ENDINGS = frozenset({"ll", "ve", "re", "d", "s", "m"})

FUNCTION_WORDS = frozenset((_INDONESIAN + _ENGLISH).split())

NUMBER_WORDS = frozenset("""
satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas belas puluh ratus ribu juta miliar milyar triliun
seratus seribu sejuta semiliar setengah separuh puluhan belasan ratusan ribuan jutaan miliaran
two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty sixty seventy eighty ninety
hundred thousand million billion trillion half
""".split())
